import type { McpPortalCallerTokenVerifier } from '@agent-collaboration/tool-access/contracts';
import type { VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import { beforeEach, afterEach, describe, it, expect } from 'vitest';

import { sealPollCapabilityV2 } from '#tool-vault-core/vault-capability-v2-sealing';
import {
	createTestDispatch,
	seedTestDispatchVault,
} from '#tool-vault-core/vault-dispatch-test-ports';
import {
	callerAuthenticationUnavailableMessage,
	pollCapabilityNotAcceptedMessage,
} from '#tool-vault-core/vault-portal-dispatch';
import {
	createControlledCentral,
	startLocalUpstream,
	armedDispatchFor,
	type ControlledCentral,
	type LocalUpstream,
} from '#tool-vault-core/vault-portal-dispatch-test-fixture';
import {
	createTemporaryVaultFile,
	type TemporaryVaultFile,
	orgA,
	orgB,
	alice,
	accountLinear,
	syntheticRootKeyRing,
	vaultEnvironment,
	syntheticUuidV7,
} from '#tool-vault-core/vault-store-test-fixture';

const nowMs = 1800000000000;
const workspaceId = syntheticUuidV7(14);
const operationId = syntheticUuidV7(15);
const pollToken = 'synthetic-central-poll';
let central: ControlledCentral;
let upstream: LocalUpstream;
let vaultFile: TemporaryVaultFile;
beforeEach(async () => {
	central = createControlledCentral();
	upstream = await startLocalUpstream();
	vaultFile = createTemporaryVaultFile();
	await seedTestDispatchVault(vaultFile, nowMs, 'synthetic-vault-secret');
});
afterEach(async () => {
	vaultFile.dispose();
	await upstream.close();
});

function dispatchWith(callerTokenVerifier: McpPortalCallerTokenVerifier): VaultDispatchPort {
	return createTestDispatch({
		callerTokenVerifier,
		rootKeyRing: syntheticRootKeyRing(1),
		central,
		upstream,
		nowMs,
		vaultFile,
		resolve: () => ['93.184.216.34'],
		deadline: () => new AbortController().signal,
	});
}

describe('verified Stage 1 caller', () => {
	const callerToken = 'synthetic.caller.jwt';
	const start = {
		callerToken,
		workspaceId,
		toolName: 'linear__create_issue',
		arguments: { title: 'Bug' },
		operationKey: syntheticUuidV7(90),
	};
	const verifier: McpPortalCallerTokenVerifier = {
		verify: async () => ({
			kind: 'verified',
			proof: {
				organizationId: orgA,
				workspaceId,
				caller: { kind: 'person', person_id: alice },
				expiresAt: nowMs / 1000 + 300,
			},
		}),
	};
	it('refuses a sealed poll capability before calling the verifier or Central', async () => {
		let verifications = 0;
		const dispatch = dispatchWith({
			verify: async (token, scope) => {
				verifications += 1;
				return verifier.verify(token, scope);
			},
		});
		const sealed = await sealPollCapabilityV2({
			keyRing: syntheticRootKeyRing(1),
			vaultEnvironment,
			nowMs,
			centralExpiresAtMs: nowMs + 600000,
			payload: {
				orgId: orgA,
				workspaceId,
				operationId,
				principal: 'person:alice',
				centralPollToken: pollToken,
			},
		});
		if (!sealed.ok) throw new Error(sealed.reason);
		const listed = await dispatch.listTools({ workspaceId, callerToken: sealed.token });
		const started = await dispatch.evaluateAndStart({ ...start, callerToken: sealed.token });
		expect(verifications).toBe(0);
		expect(central.requests).toHaveLength(0);
		for (const answer of [listed, started])
			expect(answer).toEqual({
				kind: 'refused',
				code: 'unauthenticated',
				message: pollCapabilityNotAcceptedMessage,
			});
	});
	it('clamps a long Central expiry and refuses an expired pending answer', async () => {
		const dispatch = dispatchWith(verifier);
		const pending = (duration: number): ReturnType<ControlledCentral['startResponder']> => ({
			result: 'pending' as const,
			operationId,
			approvalId: syntheticUuidV7(77),
			centralPollToken: pollToken,
			expiresAt: new Date(nowMs + duration).toISOString(),
		});
		central.startResponder = () => pending(2 * 86400000);
		expect(await dispatch.evaluateAndStart(start)).toMatchObject({
			kind: 'pending',
			expiresAtMs: nowMs + 86400000,
		});
		central.startResponder = () => pending(0);
		expect(await dispatch.evaluateAndStart(start)).toMatchObject({
			kind: 'refused',
			code: 'invalid_request',
			message: 'MCP Portal request refused.',
		});
	});
	it('addresses Central from the proof and exchanges pending credentials only for polls', async () => {
		const dispatch = dispatchWith(verifier);
		central.startResponder = () => ({
			result: 'pending',
			operationId,
			approvalId: syntheticUuidV7(77),
			centralPollToken: pollToken,
			expiresAt: new Date(nowMs + 600000).toISOString(),
		});
		const answer = await dispatch.evaluateAndStart(start);
		if (answer.kind !== 'pending') throw new Error('Missing continuation');
		expect(answer.pollCapability).toMatch(/^pcv2[.]/u);
		expect(JSON.stringify(answer)).not.toContain(pollToken);
		expect(
			await dispatch.pollDecision({
				workspaceId,
				operationId,
				pollCapability: answer.pollCapability,
			}),
		).toEqual({ decision: 'pending' });
		expect(central.requests.map((r) => r.body)).toEqual([
			{
				organizationId: orgA,
				call: {
					operation: 'evaluateAndStart',
					workspaceId,
					callerToken,
					arguments: start.arguments,
					exposedToolName: start.toolName,
					operationKey: start.operationKey,
				},
			},
			{
				organizationId: orgA,
				call: { operation: 'pollDecision', operationId, centralPollToken: pollToken },
			},
		]);
	});
	it('keeps a failed key lookup away from Central', async () => {
		const dispatch = dispatchWith({
			verify: async () => ({ kind: 'unavailable', reason: 'keys-unreachable' }),
		});
		expect(await dispatch.listTools({ workspaceId, callerToken })).toEqual({
			kind: 'refused',
			code: 'unauthenticated',
			message: callerAuthenticationUnavailableMessage,
		});
		expect(central.requests).toHaveLength(0);
	});
	it('does not unlock credentials for a mismatched immediate arm', async () => {
		const dispatch = dispatchWith(verifier);
		const dispatchLeaseId = syntheticUuidV7(50);
		const armed = await armedDispatchFor(
			{
				workspaceId,
				attachmentId: syntheticUuidV7(40),
				accountId: accountLinear,
				accountGeneration: 1,
				connectorUrl: 'https://api.linear.example/mcp',
				toolName: 'create_issue',
				canonicalArguments: start.arguments,
				backendKind: 'remote_mcp',
			},
			{ orgId: orgB, operationId, dispatchLeaseId, allowedHosts: ['api.linear.example'] },
		);
		central.startResponder = () => armed;
		expect(await dispatch.evaluateAndStart(start)).toMatchObject({
			kind: 'refused',
			code: 'invalid_request',
		});
		expect(upstream.requests).toHaveLength(0);
		expect(central.requests[1]?.body).toEqual({
			organizationId: orgA,
			call: {
				operation: 'settleOperation',
				operationId,
				dispatchLeaseId,
				outcome: { kind: 'ambiguous', reason: 'portalDropped' },
			},
		});
	});

	it.each([
		{
			reply: { result: 'notDispatched', operationId, reason: 'declined' },
			expected: { kind: 'not_dispatched', reason: 'declined' },
		},
		{
			reply: { result: 'completed', operationId, resultJson: { content: [] } },
			expected: { kind: 'completed', result: { content: [] } },
		},
		{
			reply: { result: 'ambiguous', operationId },
			expected: { kind: 'ambiguous', reason: 'operation_ambiguous' },
		},
		{
			reply: { result: 'refused', reason: { kind: 'denied' } },
			expected: {
				kind: 'refused',
				code: 'invalid_request',
				message: 'MCP Portal request refused.',
			},
		},
	] as const)('relays $reply.result without sending again', async ({ reply, expected }) => {
		central.startResponder = () => reply;
		expect(await dispatchWith(verifier).evaluateAndStart(start)).toEqual(expected);
		expect(upstream.requests).toHaveLength(0);
		expect(central.requests).toHaveLength(1);
	});
});
