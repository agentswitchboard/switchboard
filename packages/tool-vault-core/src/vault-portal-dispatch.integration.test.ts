import type { VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { CanonicalIntent } from '#tool-vault-core/canonical-intent-digest';
import { createCentralPortalRpcClient } from '#tool-vault-core/central-portal-rpc-contracts';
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
	syntheticKek,
	syntheticKeyRing,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

/**
 * Vault dispatch on real Node SQLite, the real outbound guard and a real local upstream, with a
 * controlled Central peer. Proves: B1 refusal with no effect, poll-capability authentication
 * before Central, canonical armed checks before any credential unlock, guarded dispatch and
 * settlement, and boot refusal on a persisted store opened with the wrong KEK ring.
 */
const nowMs = 1_800_000_000_000;
const workspaceId = '01900000-0000-7000-8000-00000000f00d';
const operationId = '01900000-0000-7000-8000-000000000a11';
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
		.filter((request) => request.body.method === 'Settle')
		.map((request) => request.body);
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

	it('derives org, operation and poll token only from the sealed capability', async () => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const answer = await dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await capability(),
		});
		expect(answer).toEqual({ decision: 'pending' });
		expect(central.requests).toEqual([
			{
				path: '/internal/mcp-portal',
				entry: 'private-mcp-portal',
				body: { method: 'PollDecision', orgId: orgA, operationId, centralPollToken: pollToken },
			},
		]);
	});
});

describe('Vault portal dispatch: armed dispatch', () => {
	it('dispatches the exact canonical invocation with the unlocked credential and settles completed', async () => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const intent = intentFor('/mcp');
		const armed = await armedDispatchFor(intent, {
			dispatchLeaseId: syntheticUuidV7(50),
			allowedHosts: [pinnedHost],
		});
		central.pollResponder = () => armed;
		const answer = await dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await capability(),
		});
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
				method: 'Settle',
				orgId: orgA,
				operationId,
				dispatchLeaseId: syntheticUuidV7(50),
				outcome: { kind: 'completed', result },
			},
		]);
		expect(auditOutcomes()).toEqual(['dispatched']);
		expect(JSON.stringify(answer)).not.toContain(accessToken);
	});

	it.each([
		{
			name: 'a one-byte altered argument (intent digest mismatch)',
			alter: (armed: Awaited<ReturnType<typeof armedDispatchFor>>) => ({
				...armed,
				canonicalInvocation: {
					...armed.canonicalInvocation,
					canonicalArguments: { title: 'Bug!', labels: ['p1'] },
				},
			}),
			reason: 'dispatch_refused:intent_digest_mismatch',
		},
		{
			name: 'another workspace',
			alter: async (armed: Awaited<ReturnType<typeof armedDispatchFor>>) =>
				await armedDispatchFor(
					{ ...armed.canonicalInvocation, workspaceId: syntheticUuidV7(77) },
					{ dispatchLeaseId: armed.dispatchLeaseId, allowedHosts: armed.allowedHosts },
				),
			reason: 'dispatch_refused:workspace_mismatch',
		},
		{
			name: 'a stale account generation',
			alter: async (armed: Awaited<ReturnType<typeof armedDispatchFor>>) =>
				await armedDispatchFor(
					{ ...armed.canonicalInvocation, accountGeneration: 2 },
					{ dispatchLeaseId: armed.dispatchLeaseId, allowedHosts: armed.allowedHosts },
				),
			reason: 'dispatch_refused:credential_generation_mismatch',
		},
		{
			name: 'hosts that differ from the authenticated credential copy',
			alter: (armed: Awaited<ReturnType<typeof armedDispatchFor>>) => ({
				...armed,
				allowedHosts: [pinnedHost, 'evil.example'],
			}),
			reason: 'dispatch_refused:credential_dispatch_target_mismatch',
		},
	])('refuses $name before the credential leaves Vault', async ({ alter, reason }) => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const armed = await armedDispatchFor(intentFor('/mcp'), {
			dispatchLeaseId: syntheticUuidV7(51),
			allowedHosts: [pinnedHost],
		});
		const altered = await alter(armed);
		central.pollResponder = () => altered;
		const answer = await dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await capability(),
		});
		expect(answer).toEqual({ decision: 'refused', reason });
		expect(upstream.requests).toHaveLength(0);
		expect(settleRequests()).toMatchObject([
			{
				method: 'Settle',
				outcome: {
					kind: 'ambiguous',
					reason: reason.replace('dispatch_refused:', 'not_dispatched:'),
				},
			},
		]);
		expect(auditOutcomes()).toEqual(['error']);
	});

	it.each([
		{
			path: '/redirect',
			answer: { decision: 'ambiguous', reason: 'blocked_redirect' },
			calls: 1,
			audit: 'blocked_redirect',
		},
		{
			path: '/oversized',
			answer: { decision: 'ambiguous', reason: 'response_too_large' },
			calls: 1,
			audit: 'error',
		},
	])(
		'settles $path as ambiguous without following or buffering past 256 KB',
		async ({ path, answer, calls, audit }) => {
			const dispatch = dispatchWith(syntheticKeyRing(1));
			const armed = await armedDispatchFor(intentFor(path), {
				dispatchLeaseId: syntheticUuidV7(52),
				allowedHosts: [pinnedHost],
			});
			central.pollResponder = () => armed;
			await expect(
				dispatch.pollDecision({ workspaceId, operationId, pollCapability: await capability() }),
			).resolves.toEqual(answer);
			expect(upstream.requests).toHaveLength(calls);
			expect(auditOutcomes()).toEqual([audit]);
		},
	);

	it('settles a hung upstream as ambiguous when the 45s deadline fires', async () => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const armed = await armedDispatchFor(intentFor('/hang'), {
			dispatchLeaseId: syntheticUuidV7(53),
			allowedHosts: [pinnedHost],
		});
		central.pollResponder = () => armed;
		const answer = dispatch.pollDecision({
			workspaceId,
			operationId,
			pollCapability: await capability(),
		});
		await upstream.hangReached;
		deadline.abort();
		await expect(answer).resolves.toEqual({ decision: 'ambiguous', reason: 'timeout' });
	});

	it('refuses a pinned host that resolves to a private address, without sending', async () => {
		resolvedAddresses = ['10.0.0.5'];
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const armed = await armedDispatchFor(intentFor('/mcp'), {
			dispatchLeaseId: syntheticUuidV7(54),
			allowedHosts: [pinnedHost],
		});
		central.pollResponder = () => armed;
		await expect(
			dispatch.pollDecision({ workspaceId, operationId, pollCapability: await capability() }),
		).resolves.toEqual({
			decision: 'refused',
			reason: 'dispatch_refused:private_resolved_address',
		});
		expect(upstream.requests).toHaveLength(0);
	});

	it('reports ambiguous when Central refuses a late settle', async () => {
		const dispatch = dispatchWith(syntheticKeyRing(1));
		const armed = await armedDispatchFor(intentFor('/mcp'), {
			dispatchLeaseId: syntheticUuidV7(55),
			allowedHosts: [pinnedHost],
		});
		central.pollResponder = () => armed;
		central.settleResponder = () => ({ settle: 'refused', reason: 'already_ambiguous' });
		await expect(
			dispatch.pollDecision({ workspaceId, operationId, pollCapability: await capability() }),
		).resolves.toEqual({ decision: 'ambiguous', reason: 'settle_refused:already_ambiguous' });
	});

	it('refuses to unlock a persisted store reopened with the wrong KEK ring', async () => {
		const wrongRing: VaultKekRing = { writeKey: syntheticKek(1, 42), readKeys: [] };
		const dispatch = dispatchWith(wrongRing);
		const armed = await armedDispatchFor(intentFor('/mcp'), {
			dispatchLeaseId: syntheticUuidV7(56),
			allowedHosts: [pinnedHost],
		});
		central.pollResponder = () => armed;
		await expect(
			dispatch.pollDecision({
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
		const correct = dispatchWith(syntheticKeyRing(1));
		await expect(
			correct.pollDecision({ workspaceId, operationId, pollCapability: await capability() }),
		).resolves.toMatchObject({ decision: 'completed' });
	});
});
