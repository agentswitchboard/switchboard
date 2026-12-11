import type { VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { CanonicalIntent } from '#tool-vault-core/canonical-intent-digest';
import {
	CentralPortalRpcError,
	createCentralPortalRpcClient,
	type CentralPollDecisionReply,
	type CentralSettledAmbiguity,
} from '#tool-vault-core/central-portal-rpc-contracts';
import { openNodeVaultSqliteDatabase } from '#tool-vault-core/node-sqlite/node-vault-sqlite-database';
import { sealPollCapabilityV1 } from '#tool-vault-core/vault-capability-sealing';
import type { VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import { createOrgVaultSession, type OrgVaultAccess } from '#tool-vault-core/vault-org-session';
import { createVaultOutboundGuard } from '#tool-vault-core/vault-outbound-guard';
import {
	callerAuthenticationUnavailableMessage,
	createVaultPortalDispatch,
	pollCapabilityNotAcceptedMessage,
} from '#tool-vault-core/vault-portal-dispatch';
import {
	armedDispatchFor,
	createControlledCentral,
	seedCredentialThroughCeremony,
	startLocalUpstream,
	type CentralArmedReply,
	type ControlledCentral,
	type LocalUpstream,
} from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import {
	accountLinear,
	alice,
	connectorLinear,
	createTemporaryVaultFile,
	credentialMaterial,
	orgA,
	orgB,
	syntheticKek,
	syntheticKeyRing,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

/**
 * Vault dispatch on real Node SQLite, the real outbound guard and a real local upstream, with a
 * controlled Central peer speaking the merged `DEL-MP-1a` wire (`McpPortalRequest` /
 * `McpPortalReply`). Proves: B1 refusal with no effect, poll-capability authentication before
 * Central, canonical armed checks (org, operation, workspace, digest) before any credential
 * unlock, guarded dispatch with the `McpSettledAmbiguity` codes, reply relaying, and boot refusal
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
	vaultFile = createTemporaryVaultFile();
	const { store } = vaultFile.open(syntheticKeyRing(1));
	expect((await store.bootKeyRing(nowMs)).ok).toBe(true);
	await seedCredentialThroughCeremony(store, {
		ceremonyId: syntheticUuidV7(1),
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		targetGeneration: 1,
		material: credentialMaterial(accessToken, { allowedHosts: [pinnedHost] }),
		nowMs,
	});
});
afterEach(() => {
	vaultFile.dispose();
});

function dispatchWith(keyRing: VaultKekRing): VaultDispatchPort {
	const database = openNodeVaultSqliteDatabase({ filePath: vaultFile.filePath });
	const session = createOrgVaultSession({
		orgId: orgA,
		keyRing,
		transactions: database.transactions,
	});
	const orgVaults: OrgVaultAccess = {
		unlockForArmedDispatch: async (orgId, target) => {
			expect(orgId).toBe(orgA);
			return await session.unlockForArmedDispatch(target, nowMs);
		},
		recordDispatchAudit: async (orgId, record) => {
			expect(orgId).toBe(orgA);
			return await session.recordDispatchAudit(record, nowMs);
		},
	};
	return createVaultPortalDispatch({
		keyRing,
		nowMs: () => nowMs,
		central: createCentralPortalRpcClient(central.fetchCentral),
		orgVaults,
		outbound: createVaultOutboundGuard({
			fetch: async (url, init) =>
				await fetch(`${upstream.origin}${new URL(url).pathname}`, {
					method: init.method,
					headers: init.headers,
					body: init.body,
					redirect: init.redirect,
					signal: init.signal,
				}),
			resolveHostAddresses: async () => resolvedAddresses,
			createDeadlineSignal: () => deadline.signal,
		}),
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
	keyRing: VaultKekRing = syntheticKeyRing(1),
	overrides: { readonly expiresAtMs?: number; readonly operationId?: string } = {},
): Promise<string> {
	return await sealPollCapabilityV1(keyRing, {
		orgId: orgA,
		workspaceId,
		operationId: overrides.operationId ?? operationId,
		principal: 'machine:01900000-0000-7000-8000-0000000000aa',
		centralPollToken: pollToken,
		expiresAtMs: overrides.expiresAtMs ?? nowMs + 600_000,
	});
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
		const dispatch = dispatchWith(syntheticKeyRing(1));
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

describe('Vault portal dispatch: poll capability authentication', () => {
	it.each([
		{
			name: 'forged',
			make: async () => `${(await capability()).slice(0, -2)}AA`,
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
			make: async () => await capability({ writeKey: syntheticKek(9), readKeys: [] }),
			reason: 'poll_capability_unknown_key_generation',
		},
	])('refuses a $name capability before Central is reached', async ({ make, reason }) => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const answer = await dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await make(),
		});
		expect(answer).toEqual({ decision: 'refused', reason });
		expect(central.requests).toHaveLength(0);
	});

	it('sends McpPortalRequest pollDecision with org, operation and token from the capability only', async () => {
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual({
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
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual(answer);
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([]);
	});

	it('refuses an armed reply whose backend kind uses the stored spelling on the wire', async () => {
		const armed = await armedFor(intentFor('/mcp'));
		central.fetchCentral = async () =>
			Response.json({ ...armed, dispatch: { ...armed.dispatch, backendKind: 'remote_mcp' } });
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).rejects.toThrow(CentralPortalRpcError);
		expect(upstream.requests).toHaveLength(0);
	});
});

describe('Vault portal dispatch: armed dispatch', () => {
	it('dispatches the exact canonical invocation with the unlocked credential and settles completed', async () => {
		const armed = await armedFor(intentFor('/mcp'));
		expect(armed.dispatch.backendKind).toBe('remoteMcp');
		central.pollResponder = () => armed;
		const answer = await poll(dispatchWith(syntheticKeyRing(1)));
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
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual({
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
			await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual({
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
		const answer = poll(dispatchWith(syntheticKeyRing(1)));
		await upstream.hangReached;
		deadline.abort();
		await expect(answer).resolves.toEqual({ decision: 'ambiguous', reason: 'timeout' });
		expect(settleRequests()).toEqual([ambiguousSettle('vaultFetchTimeout')]);
	});

	it('refuses a pinned host that resolves to a private address without sending, settling networkError', async () => {
		resolvedAddresses = ['10.0.0.5'];
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:private_resolved_address',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toEqual([ambiguousSettle('networkError')]);
	});

	it('reports ambiguous when Central refuses a late settle', async () => {
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		central.settleResponder = () => ({ result: 'refused', reason: { kind: 'alreadyAmbiguous' } });
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toEqual({
			decision: 'ambiguous',
			reason: 'settle_refused:alreadyAmbiguous',
		});
	});

	it('refuses to unlock a persisted store reopened with the wrong KEK ring', async () => {
		const wrongRing: VaultKekRing = { writeKey: syntheticKek(1, 42), readKeys: [] };
		central.pollResponder = await armedFor(intentFor('/mcp')).then((armed) => () => armed);
		await expect(
			dispatchWith(wrongRing).pollDecision({
				workspaceId,
				operationId,
				pollCapability: await capability(wrongRing),
			}),
		).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:credential_vault_boot_refused',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(auditOutcomes()).toEqual([]);
		await expect(poll(dispatchWith(syntheticKeyRing(1)))).resolves.toMatchObject({
			decision: 'completed',
		});
	});
});
