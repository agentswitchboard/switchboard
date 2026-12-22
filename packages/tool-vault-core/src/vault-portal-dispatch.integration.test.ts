import { createMcpPortalCallerTokenVerifier } from '@agent-collaboration/tool-access/contracts';
import type { VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CanonicalIntent } from '#tool-vault-core/canonical-intent-digest';
import {
	CentralPortalRpcError,
	createCentralPortalRpcClient,
	type CentralPollDecisionReply,
	type CentralSettledAmbiguity,
} from '#tool-vault-core/central-portal-rpc-contracts';
import type { RootKekRing } from '#tool-vault-core/root-kek-ring';
import { sealPollCapabilityV2 } from '#tool-vault-core/vault-capability-v2-sealing';
import {
	createTestDispatch,
	createObservedTestDispatch,
	type ObservedDispatch,
	seedTestDispatchVault,
} from '#tool-vault-core/vault-dispatch-test-ports';
import {
	callerAuthenticationUnavailableMessage,
	createVaultPortalDispatch,
	pollCapabilityNotAcceptedMessage,
} from '#tool-vault-core/vault-portal-dispatch';
import {
	armedDispatchFor,
	createControlledCentral,
	startLocalUpstream,
	type CentralArmedReply,
	type ControlledCentral,
	type LocalUpstream,
} from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import {
	accountLinear,
	createTemporaryVaultFile,
	orgA,
	orgB,
	syntheticRootKeyRing,
	vaultEnvironment,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

import {
	baseClaims,
	createMcpTestIssuer,
	issuedAt,
} from '../../tool-access/src/contracts/mcp-token-test-fixture.js';

/**
 * Vault dispatch on real Node SQLite, the real outbound guard and a real local upstream, with a
 * controlled Central peer speaking the merged `DEL-MP-1a` wire (`McpPortalRequest` /
 * `McpPortalReply`). Proves: B1 refusal with no effect, poll-capability authentication before
 * Central, canonical armed checks (org, operation, workspace, digest) before any credential
 * unlock, guarded dispatch with the `McpSettledAmbiguity` codes, reply relaying, and key refusal
 * on a persisted store opened with the wrong KEK ring.
 */
const nowMs = 1_800_000_000_000;
const workspaceId = '01900000-0000-7000-8000-00000000f00d';
const operationId = '01900000-0000-7000-8000-000000000a11';
const leaseId = syntheticUuidV7(50);
const pinnedHost = 'api.linear.example';
const publicAddress = '93.184.216.34';
const accessToken = 'access-token-sentinel-55';
const pollToken = 'central-poll-token-sentinel';

let upstream: LocalUpstream;
let central: ControlledCentral;
let vaultFile: TemporaryVaultFile;
let resolvedAddresses: readonly string[];
let deadline: AbortController;
/** Every timeout the outbound guard asked its deadline factory for. */
let requestedDeadlinesMs: number[];
/** The private RPC's `vaultFetchTimeout` bound (program design §1). */
const contractDispatchTimeoutMs = 45_000;

beforeAll(async () => {
	upstream = await startLocalUpstream();
});
afterAll(async () => {
	await upstream.close();
});
beforeEach(async () => {
	central = createControlledCentral();
	upstream.requests.length = 0;
	resolvedAddresses = [publicAddress];
	deadline = new AbortController();
	requestedDeadlinesMs = [];
	vaultFile = createTemporaryVaultFile();
	await seedTestDispatchVault(vaultFile, nowMs, accessToken);
});
afterEach(() => {
	vaultFile.dispose();
});

function dispatchWith(
	keyRing: RootKekRing,
	orgVaults?: Parameters<typeof createTestDispatch>[0]['orgVaults'],
): VaultDispatchPort {
	return createTestDispatch({
		rootKeyRing: keyRing,
		...(orgVaults ? { orgVaults } : {}),
		central,
		upstream,
		vaultFile,
		nowMs,
		resolve: () => resolvedAddresses,
		deadline: (timeoutMs) => {
			requestedDeadlinesMs.push(timeoutMs);
			return deadline.signal;
		},
	});
}
function intentFor(path: string, overrides: Partial<CanonicalIntent> = {}): CanonicalIntent {
	return {
		workspaceId,
		attachmentId: syntheticUuidV7(40),
		accountId: accountLinear,
		accountGeneration: 1,
		connectorUrl: `https://${pinnedHost}${path}`,
		toolName: 'create_issue',
		canonicalArguments: { title: 'Bug', labels: ['p1'] },
		backendKind: 'remote_mcp',
		...overrides,
	};
}

/** Central arms this test's operation in org A, unless a test says otherwise. */
async function armedFor(
	intent: CanonicalIntent,
	overrides: {
		readonly orgId?: string;
		readonly operationId?: string;
		readonly allowedHosts?: readonly string[];
	} = {},
): Promise<CentralArmedReply> {
	return await armedDispatchFor(intent, {
		orgId: overrides.orgId ?? orgA,
		operationId: overrides.operationId ?? operationId,
		dispatchLeaseId: leaseId,
		allowedHosts: overrides.allowedHosts ?? [pinnedHost],
	});
}

async function capability(
	keyRing: RootKekRing = syntheticRootKeyRing(1),
	overrides: {
		readonly vaultEnvironment?: string;
		readonly expiresAtMs?: number;
		readonly operationId?: string;
	} = {},
): Promise<string> {
	const sealed = await sealPollCapabilityV2({
		keyRing,
		vaultEnvironment: overrides.vaultEnvironment ?? vaultEnvironment,
		nowMs: nowMs - 1,
		centralExpiresAtMs: overrides.expiresAtMs ?? nowMs + 600_000,
		payload: {
			orgId: orgA,
			workspaceId,
			operationId: overrides.operationId ?? operationId,
			principal: 'machine:01900000-0000-7000-8000-0000000000aa',
			centralPollToken: pollToken,
		},
	});
	if (!sealed.ok) throw new Error(sealed.reason);
	return sealed.token;
}

async function poll(dispatch: VaultDispatchPort): ReturnType<VaultDispatchPort['pollDecision']> {
	return await dispatch.pollDecision({
		workspaceId,
		operationId,
		pollCapability: await capability(),
	});
}

function auditOutcomes(): readonly unknown[] {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		return connection.prepare('SELECT outcome FROM vault_outbound_audit').pluck().all();
	} finally {
		connection.close();
	}
}

function settleRequests(): readonly unknown[] {
	return central.requests
		.filter((request) => request.body.call.operation === 'settleOperation')
		.map((request) => request.body);
}

function ambiguousSettle(reason: CentralSettledAmbiguity): unknown {
	return {
		organizationId: orgA,
		call: {
			operation: 'settleOperation',
			operationId,
			dispatchLeaseId: leaseId,
			outcome: { kind: 'ambiguous', reason },
		},
	};
}

describe('Vault portal dispatch: pre-Stage-1 caller refusal (B1)', () => {
	it('refuses listTools and evaluateAndStart unauthenticated with no Central, store or upstream effect', async () => {
		const dispatch = dispatchWith(syntheticRootKeyRing(1));
		const sealed = await capability();
		await expect(
			dispatch.listTools({ workspaceId, callerToken: 'eyJ.caller.jwt' }),
		).resolves.toEqual({
			kind: 'refused',
			code: 'unauthenticated',
			message: callerAuthenticationUnavailableMessage,
		});
		await expect(
			dispatch.evaluateAndStart({
				workspaceId,
				callerToken: sealed,
				toolName: 'linear__create_issue',
				arguments: {},
				operationKey: null,
			}),
		).resolves.toEqual({
			kind: 'refused',
			code: 'unauthenticated',
			message: pollCapabilityNotAcceptedMessage,
		});
		expect(central.requests).toHaveLength(0);
		expect(upstream.requests).toHaveLength(0);
		expect(auditOutcomes()).toEqual([]);
	});
});

describe.each([
	{ missing: 'root key ring', rootKeyRing: null, vaultEnvironment },
	{ missing: 'vault environment', rootKeyRing: syntheticRootKeyRing(1), vaultEnvironment: null },
])(
	'Vault portal dispatch without a $missing',
	({ missing, rootKeyRing, vaultEnvironment: environment }) => {
		const claims = {
			...baseClaims,
			exp: issuedAt + 300,
			sub: 'person:alice',
			caller: { kind: 'person', person_id: 'alice' },
			workspace_id: workspaceId,
			aud: 'switchboard-mcp-portal',
			token_profile: 'mcp-portal-caller',
		};
		const start = {
			workspaceId,
			toolName: 'linear__create_issue',
			arguments: {},
			operationKey: null,
		};
		let issuer: Awaited<ReturnType<typeof createMcpTestIssuer>>;
		let callerToken: string;
		beforeAll(async () => {
			issuer = await createMcpTestIssuer();
			callerToken = await issuer.sign(claims);
		});

		function unexpectedEffect(): never {
			throw new Error(`Unexpected Vault or outbound access without a ${missing}`);
		}
		function dispatch(withVerifier: boolean = true): VaultDispatchPort {
			return createVaultPortalDispatch({
				rootKeyRing,
				vaultEnvironment: environment,
				...(withVerifier
					? { callerTokenVerifier: createMcpPortalCallerTokenVerifier(issuer.options) }
					: {}),
				nowMs: () => nowMs,
				central: createCentralPortalRpcClient(central.fetchCentral),
				orgVaults: {
					unlockForArmedDispatch: unexpectedEffect,
					recordDispatchAudit: unexpectedEffect,
				},
				outbound: { dispatchMcpToolCall: unexpectedEffect },
			});
		}

		it('lists tools through Central using the authenticated organization and workspace', async () => {
			central.listResponder = () => ({
				result: 'tools',
				tools: [
					{
						exposedName: start.toolName,
						attachmentId: syntheticUuidV7(40),
						toolName: 'create_issue',
						inputSchema: { type: 'object' },
						loadingMode: 'direct',
					},
				],
			});
			expect(await dispatch().listTools({ workspaceId, callerToken })).toEqual({
				kind: 'listed',
				tools: [
					{ name: start.toolName, description: 'create_issue', inputSchema: { type: 'object' } },
				],
			});
			expect(central.requests).toEqual([
				{
					path: '/internal/mcp-portal',
					entry: 'private-mcp-portal',
					body: {
						organizationId: claims.organization_id,
						call: { operation: 'listTools', workspaceId, callerToken },
					},
				},
			]);
		});

		it('refuses unauthenticated discovery and starts before revealing configuration availability', async () => {
			const other = await createMcpTestIssuer();
			const verified = dispatch();
			const cases = [
				{ port: dispatch(false), token: callerToken },
				{ port: verified, token: await other.sign(claims) },
				{
					port: verified,
					token: await issuer.sign({ ...claims, iat: issuedAt - 300, exp: issuedAt }),
				},
				{
					port: verified,
					token: await issuer.sign({ ...claims, workspace_id: syntheticUuidV7(99) }),
				},
				{ port: verified, token: await capability() },
			];
			await Promise.all(
				cases.map(async ({ port, token }) => {
					const refused = {
						kind: 'refused',
						code: 'unauthenticated',
						message: token.startsWith('pcv2.')
							? pollCapabilityNotAcceptedMessage
							: callerAuthenticationUnavailableMessage,
					};
					expect(await port.listTools({ workspaceId, callerToken: token })).toEqual(refused);
					expect(await port.evaluateAndStart({ ...start, callerToken: token })).toEqual(refused);
				}),
			);
			expect(central.requests).toEqual([]);
		});

		it('refuses a verified start before Central can create an unpollable operation', async () => {
			expect(await dispatch().evaluateAndStart({ ...start, callerToken })).toEqual({
				kind: 'refused',
				code: 'invalid_request',
				message: 'MCP Portal request refused.',
			});
			expect(central.requests).toEqual([]);
		});

		it('refuses an otherwise valid poll as forged before contacting Central', async () => {
			expect(await poll(dispatch())).toEqual({
				decision: 'refused',
				reason: 'poll_capability_forged',
			});
			expect(central.requests).toEqual([]);
		});
	},
);

describe('Vault portal dispatch: poll capability authentication', () => {
	it.each([
		{
			name: 'forged',
			make: async () => {
				const token = await capability();
				return token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
			},
			reason: 'poll_capability_forged',
		},
		{
			name: 'sealed in another environment',
			make: async () => await capability(undefined, { vaultEnvironment: 'other' }),
			reason: 'poll_capability_forged',
		},
		{
			name: 'expired',
			make: async () => await capability(undefined, { expiresAtMs: nowMs }),
			reason: 'poll_capability_expired',
		},
		{
			name: 'for another operation',
			make: async () => await capability(undefined, { operationId: syntheticUuidV7(99) }),
			reason: 'poll_capability_operation_mismatch',
		},
		{
			name: 'sealed by a key the Vault does not hold',
			make: async () => await capability(syntheticRootKeyRing(9)),
			reason: 'poll_capability_unknown_root_key',
		},
	])('refuses a $name capability before Central is reached', async ({ make, reason }) => {
		const dispatch = dispatchWith(syntheticRootKeyRing(1));
		const answer = await dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await make(),
		});
		expect(answer).toEqual({ decision: 'refused', reason });
		expect(central.requests).toHaveLength(0);
	});

	it('sends McpPortalRequest pollDecision with org, operation and token from the capability only', async () => {
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'pending',
		});
		expect(central.requests).toEqual([
			{
				path: '/internal/mcp-portal',
				entry: 'private-mcp-portal',
				body: {
					organizationId: orgA,
					call: { operation: 'pollDecision', operationId, centralPollToken: pollToken },
				},
			},
		]);
	});
});

describe('Vault portal dispatch: McpPortalReply relaying', () => {
	it.each<{
		readonly name: string;
		readonly reply: CentralPollDecisionReply;
		readonly answer: unknown;
	}>([
		{
			name: 'completed (stored result)',
			reply: {
				result: 'completed',
				operationId,
				resultJson: { content: [{ type: 'text', text: 'stored' }] },
			},
			answer: { decision: 'completed', result: { content: [{ type: 'text', text: 'stored' }] } },
		},
		{
			name: 'notDispatched superseded',
			reply: { result: 'notDispatched', operationId, reason: 'superseded' },
			answer: { decision: 'not_dispatched', reason: 'superseded' },
		},
		{
			name: 'ambiguous',
			reply: { result: 'ambiguous', operationId },
			answer: { decision: 'ambiguous', reason: 'operation_ambiguous' },
		},
		{
			name: 'refused wrongToken',
			reply: { result: 'refused', reason: { kind: 'wrongToken' } },
			answer: { decision: 'refused', reason: 'wrongToken' },
		},
	])('relays $name to the Portal without dispatching', async ({ reply, answer }) => {
		central.pollResponder = () => reply;
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual(answer);
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([]);
	});

	it('refuses an armed reply whose backend kind uses the stored spelling on the wire', async () => {
		const armed = await armedFor(intentFor('/mcp'));
		central.fetchCentral = async () =>
			Response.json({ ...armed, dispatch: { ...armed.dispatch, backendKind: 'remote_mcp' } });
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).rejects.toThrow(
			CentralPortalRpcError,
		);
		expect(upstream.requests).toHaveLength(0);
	});
});

describe('Vault portal dispatch: reply operation correlation', () => {
	const otherOperationId = syntheticUuidV7(97);

	it.each<{ readonly name: string; readonly reply: CentralPollDecisionReply }>([
		{
			name: 'pending',
			reply: {
				result: 'pending',
				operationId: otherOperationId,
				approvalId: syntheticUuidV7(96),
				centralPollToken: pollToken,
				expiresAt: '2027-01-15T08:00:00Z',
			},
		},
		{
			name: 'completed',
			reply: { result: 'completed', operationId: otherOperationId, resultJson: { content: [] } },
		},
		{ name: 'ambiguous', reply: { result: 'ambiguous', operationId: otherOperationId } },
		{
			name: 'notDispatched',
			reply: { result: 'notDispatched', operationId: otherOperationId, reason: 'declined' },
		},
	])('refuses a $name poll reply that names another operation', async ({ reply }) => {
		central.pollResponder = () => reply;
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).rejects.toThrow(
			CentralPortalRpcError,
		);
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([]);
	});

	it('reports settle_unconfirmed when Central confirms a settle for another operation', async () => {
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		central.settleResponder = () => ({ result: 'settled', operationId: otherOperationId });
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'ambiguous',
			reason: 'settle_unconfirmed',
		});
		expect(upstream.requests).toHaveLength(1);
		expect(settleRequests()).toHaveLength(1);
	});
});

describe('Vault portal dispatch: armed value domains match Central mcp_values', () => {
	const thirtyThreeHosts = [
		pinnedHost,
		...Array.from({ length: 32 }, (_, index) => `h${String(index)}.linear.example`),
	];

	it('accepts 33 pinned hosts: Central sets no count bound, so the reply reaches the credential check', async () => {
		central.pollResponder = await armedFor(intentFor('/mcp'), {
			allowedHosts: thirtyThreeHosts,
		}).then((armed) => () => armed);
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:credential_dispatch_target_mismatch',
		});
	});

	it.each([
		{
			name: 'a 128-byte multibyte tool name',
			intent: intentFor('/mcp', { toolName: 'é'.repeat(64) }),
		},
		{
			name: 'a tool name with a slash and a space',
			intent: intentFor('/mcp', { toolName: 'search/issues by text' }),
		},
	])('dispatches $name', async ({ intent }) => {
		central.pollResponder = await armedFor(intent).then((armed) => () => armed);
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toMatchObject({
			decision: 'completed',
		});
	});

	it('accepts an RFC 3339 deadline with fractional seconds and a numeric offset', async () => {
		const armed = await armedFor(intentFor('/mcp'));
		central.pollResponder = () => ({
			...armed,
			dispatch: { ...armed.dispatch, armedDeadline: '2027-01-15T08:01:00.123456789+00:00' },
		});
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toMatchObject({
			decision: 'completed',
		});
	});

	it.each([
		{
			name: "armedDeadline '2026'",
			arm: async (): Promise<CentralArmedReply> => {
				const armed = await armedFor(intentFor('/mcp'));
				return { ...armed, dispatch: { ...armed.dispatch, armedDeadline: '2026' } };
			},
		},
		{
			name: 'an http connector URL',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { connectorUrl: `http://${pinnedHost}/mcp` })),
		},
		{
			name: 'a 129-byte tool name',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { toolName: 'x'.repeat(129) })),
		},
		{
			name: '65 two-byte characters (130 bytes) as a tool name',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { toolName: 'é'.repeat(65) })),
		},
		{
			name: 'a control character in the tool name',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { toolName: 'create\u0000issue' })),
		},
		{
			name: "the host 'UPPER_invalid'",
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp'), { allowedHosts: [pinnedHost, 'UPPER_invalid'] }),
		},
		{
			name: 'a host label that ends with a hyphen',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp'), { allowedHosts: ['api-.linear.example'] }),
		},
	])('refuses an armed reply with $name before anything is unlocked', async ({ arm }) => {
		const armed = await arm();
		// Answered raw: the controlled Central validates its own replies and would refuse to send it.
		central.fetchCentral = async () => Response.json(armed);
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).rejects.toThrow(
			CentralPortalRpcError,
		);
		expect(upstream.requests).toHaveLength(0);
		expect(auditOutcomes()).toEqual([]);
	});
});

describe('Vault portal dispatch: armed dispatch', () => {
	it('dispatches the exact canonical invocation with the unlocked credential and settles completed', async () => {
		const armed = await armedFor(intentFor('/mcp'));
		expect(armed.dispatch.backendKind).toBe('remoteMcp');
		central.pollResponder = () => armed;
		const answer = await poll(dispatchWith(syntheticRootKeyRing(1)));
		const result = { content: [{ type: 'text', text: 'created LIN-7' }] };
		expect(answer).toEqual({ decision: 'completed', result });
		expect(upstream.requests).toEqual([
			{
				path: '/mcp',
				authorization: `Bearer ${accessToken}`,
				body: `{"id":"${operationId}","jsonrpc":"2.0","method":"tools/call","params":{"arguments":{"labels":["p1"],"title":"Bug"},"name":"create_issue"}}`,
			},
		]);
		expect(settleRequests()).toEqual([
			{
				organizationId: orgA,
				call: {
					operation: 'settleOperation',
					operationId,
					dispatchLeaseId: leaseId,
					outcome: { kind: 'completed', result },
				},
			},
		]);
		expect(auditOutcomes()).toEqual(['dispatched']);
		expect(JSON.stringify(answer)).not.toContain(accessToken);
	});

	it.each([
		{
			name: 'a one-byte altered argument (intent digest mismatch)',
			arm: async (): Promise<CentralArmedReply> => {
				const armed = await armedFor(intentFor('/mcp'));
				return {
					...armed,
					dispatch: { ...armed.dispatch, canonicalArguments: { title: 'Bug!', labels: ['p1'] } },
				};
			},
			reason: 'dispatch_refused:intent_digest_mismatch',
		},
		{
			name: 'another organization',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp'), { orgId: orgB }),
			reason: 'dispatch_refused:org_mismatch',
		},
		{
			name: 'another operation',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp'), { operationId: syntheticUuidV7(98) }),
			reason: 'dispatch_refused:operation_mismatch',
		},
		{
			name: 'another workspace',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { workspaceId: syntheticUuidV7(77) })),
			reason: 'dispatch_refused:workspace_mismatch',
		},
		{
			name: 'a stale account generation',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp', { accountGeneration: 2 })),
			reason: 'dispatch_refused:credential_generation_mismatch',
		},
		{
			name: 'hosts that differ from the authenticated credential copy',
			arm: async (): Promise<CentralArmedReply> =>
				await armedFor(intentFor('/mcp'), { allowedHosts: [pinnedHost, 'evil.example'] }),
			reason: 'dispatch_refused:credential_dispatch_target_mismatch',
		},
	])('refuses $name before the credential leaves Vault', async ({ arm, reason }) => {
		const armed = await arm();
		central.pollResponder = () => armed;
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'refused',
			reason,
		});
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([ambiguousSettle('portalDropped')]);
		expect(auditOutcomes()).toEqual(['error']);
	});

	it.each([
		{ path: '/redirect', reason: 'blocked_redirect', audit: 'blocked_redirect' },
		{ path: '/oversized', reason: 'response_too_large', audit: 'error' },
	])(
		'settles $path as networkError without following or buffering past 256 KB',
		async ({ path, reason, audit }) => {
			central.pollResponder = await armedFor(intentFor(path)).then((armed) => () => armed);
			await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
				decision: 'ambiguous',
				reason,
			});
			expect(upstream.requests).toHaveLength(1);
			expect(settleRequests()).toEqual([ambiguousSettle('networkError')]);
			expect(auditOutcomes()).toEqual([audit]);
		},
	);

	it('settles a hung upstream as vaultFetchTimeout when the 45s deadline fires', async () => {
		central.pollResponder = await armedFor(intentFor('/hang')).then((armed) => () => armed);
		const answer = poll(dispatchWith(syntheticRootKeyRing(1)));
		await upstream.hangReached;
		// The dispatch asked for exactly the contract bound; the abort below stands in for it firing.
		expect(requestedDeadlinesMs).toEqual([contractDispatchTimeoutMs]);
		deadline.abort();
		await expect(answer).resolves.toEqual({ decision: 'ambiguous', reason: 'timeout' });
		expect(settleRequests()).toEqual([ambiguousSettle('vaultFetchTimeout')]);
	});

	it('refuses a pinned host that resolves to a private address without sending, settling networkError', async () => {
		resolvedAddresses = ['10.0.0.5'];
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:private_resolved_address',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([ambiguousSettle('networkError')]);
	});

	it('reports ambiguous when Central refuses a late settle', async () => {
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		central.settleResponder = () => ({ result: 'refused', reason: { kind: 'alreadyAmbiguous' } });
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toEqual({
			decision: 'ambiguous',
			reason: 'settle_refused:alreadyAmbiguous',
		});
	});

	it('settles a missing root ring without an upstream call or audit row', async () => {
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		const dispatch = dispatchWith(syntheticRootKeyRing(1), {
			unlockForArmedDispatch: async () => ({ ok: false, reason: 'root_key_ring_unavailable' }),
			recordDispatchAudit: async () => 'root_key_ring_unavailable',
		});
		expect(await poll(dispatch)).toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:credential_root_key_ring_unavailable',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(auditOutcomes()).toEqual([]);
		expect(settleRequests()).toEqual([ambiguousSettle('portalDropped')]);
	});
	it('refuses to unlock a persisted store reopened with the wrong KEK ring', async () => {
		const wrongRing: RootKekRing = syntheticRootKeyRing(1, 42);
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		await expect(
			dispatchWith(wrongRing).pollDecision({
				workspaceId,
				operationId,
				pollCapability: await capability(wrongRing),
			}),
		).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:credential_org_key_unavailable',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(auditOutcomes()).toEqual(['error']);
		expect(settleRequests()).toEqual([ambiguousSettle('portalDropped')]);
		await expect(poll(dispatchWith(syntheticRootKeyRing(1)))).resolves.toMatchObject({
			decision: 'completed',
		});
	});
});

function expectDropped(dispatch: ObservedDispatch, unlocks: number): void {
	expect(dispatch.unlock).toHaveBeenCalledTimes(unlocks);
	expect(dispatch.outboundCall).not.toHaveBeenCalled();
	expect(upstream.requests).toHaveLength(0);
	expect(settleRequests()).toEqual([ambiguousSettle('portalDropped')]);
	expect(dispatch.recordAudit).toHaveBeenCalledExactlyOnceWith(
		orgA,
		expect.objectContaining({ outcome: 'error', httpStatus: null }),
	);
	expect(auditOutcomes()).toEqual(['error']);
}

describe('armed deadline', () => {
	const deadlineMs = nowMs + 60_000;
	const expired = { decision: 'refused', reason: 'dispatch_refused:armed_deadline_expired' };

	async function armAtBoundary(
		clock: () => number,
		accountId: string | null = accountLinear,
		afterUnlock?: () => void,
	): Promise<ObservedDispatch> {
		const armed = await armedFor(intentFor('/mcp', { accountId }));
		expect(Date.parse(armed.dispatch.armedDeadline)).toBe(deadlineMs);
		central.pollResponder = () => armed;
		central.startResponder = () => armed;
		return createObservedTestDispatch(
			{
				rootKeyRing: syntheticRootKeyRing(1),
				central,
				upstream,
				vaultFile,
				nowMs: clock,
				resolve: () => resolvedAddresses,
				deadline: () => deadline.signal,
				callerTokenVerifier: {
					verify: async () => ({
						kind: 'verified',
						proof: {
							organizationId: orgA,
							workspaceId,
							caller: { kind: 'person', person_id: 'alice' },
							expiresAt: issuedAt + 300,
						},
					}),
				},
			},
			afterUnlock,
		);
	}

	it('dispatches once one millisecond before expiry', async () => {
		const dispatch = await armAtBoundary(() => deadlineMs - 1);
		expect(await poll(dispatch)).toMatchObject({ decision: 'completed' });
		expect(dispatch.unlock).toHaveBeenCalledTimes(1);
		expect(dispatch.outboundCall).toHaveBeenCalledTimes(1);
		expect(upstream.requests).toHaveLength(1);
	});

	it.each([0, 1])('refuses before unlock at expiry + %i ms', async (delta) => {
		const dispatch = await armAtBoundary(() => deadlineMs + delta);
		expect(await poll(dispatch)).toEqual(expired);
		expectDropped(dispatch, 0);
	});

	it('refuses a non-finite clock after opening the poll capability', async () => {
		const clock = vi
			.fn(() => nowMs)
			.mockReturnValueOnce(nowMs)
			.mockReturnValueOnce(Number.NaN);
		const dispatch = await armAtBoundary(clock);
		expect(await poll(dispatch)).toEqual(expired);
		expectDropped(dispatch, 0);
	});

	it.each([0, 1])('refuses after unlock finishes at expiry + %i ms', async (delta) => {
		let currentMs = deadlineMs - 1;
		const dispatch = await armAtBoundary(
			() => currentMs,
			accountLinear,
			() => {
				currentMs = deadlineMs + delta;
			},
		);
		expect(await poll(dispatch)).toEqual(expired);
		expectDropped(dispatch, 1);
	});

	it('rechecks before sending an invocation that needs no credential', async () => {
		const clock = vi
			.fn(() => deadlineMs)
			.mockReturnValueOnce(nowMs)
			.mockReturnValueOnce(deadlineMs - 1);
		const dispatch = await armAtBoundary(clock, null);
		expect(await poll(dispatch)).toEqual(expired);
		expectDropped(dispatch, 0);
	});

	it('refuses an immediate arm at expiry through evaluateAndStart', async () => {
		const dispatch = await armAtBoundary(() => deadlineMs);
		expect(
			await dispatch.evaluateAndStart({
				workspaceId,
				callerToken: 'synthetic.caller.jwt',
				toolName: 'linear__create_issue',
				arguments: { title: 'Bug' },
				operationKey: null,
			}),
		).toEqual({ kind: 'refused', code: 'invalid_request', message: 'MCP Portal request refused.' });
		expectDropped(dispatch, 0);
	});
});
