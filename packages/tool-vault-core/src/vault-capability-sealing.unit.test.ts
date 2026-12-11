import { describe, expect, it } from 'vitest';

import { decodeBase64Url, encodeBase64Url } from '#tool-vault-core/vault-byte-encoding';
import {
	computeOAuthStateDigest,
	openOAuthStateV1,
	openPollCapabilityV1,
	sealOAuthStateV1,
	sealPollCapabilityV1,
	type OAuthStatePayloadV1,
} from '#tool-vault-core/vault-capability-sealing';
import {
	accountLinear,
	alice,
	connectorLinear,
	orgA,
	orgB,
	syntheticKek,
	syntheticKeyRing,
} from '#tool-vault-core/vault-store-test-fixture';

const keyRing = syntheticKeyRing(2, [1]);
const bob = '01900000-0000-7000-8000-000000000b0b';
const workspaceW = '01900000-0000-7000-8000-00000000a5a5';
const operationOne = '01900000-0000-7000-8000-0000000000e1';
const operationTwo = '01900000-0000-7000-8000-0000000000e2';

const statePayload: OAuthStatePayloadV1 = {
	orgId: orgA,
	personId: alice,
	connectorId: connectorLinear,
	accountId: accountLinear,
	ceremonyId: '01900000-0000-7000-8000-0000000000c1',
	expectedPriorGeneration: 3,
	targetGeneration: 4,
	expiresAtMs: 900_000,
};

/** Replaces the ciphertext segment of a sealed token with a one-bit change. */
function flipCiphertextBit(token: string): string {
	const parts = token.split('.');
	const ciphertext = decodeBase64Url(parts[3] ?? '');
	if (ciphertext === null) throw new Error('fixture token has no ciphertext');
	ciphertext[0] = (ciphertext[0] ?? 0) ^ 0x01;
	return [parts[0], parts[1], parts[2], encodeBase64Url(ciphertext)].join('.');
}

async function samplePollCapability(expiresAtMs = 400_000): Promise<string> {
	return await sealPollCapabilityV1(keyRing, {
		orgId: orgA,
		workspaceId: workspaceW,
		operationId: operationOne,
		principal: 'machine-session-7',
		centralPollToken: 'central-poll-token-1',
		expiresAtMs,
	});
}

describe('oauth-state/v1', () => {
	it('opens for the session person before expiry and yields the SHA-256 state digest', async () => {
		// Arrange
		const sealedState = await sealOAuthStateV1(keyRing, statePayload);

		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState,
			sessionPersonId: alice,
			nowMs: 899_999,
		});

		// Assert
		expect(opened).toEqual({
			ok: true,
			state: statePayload,
			stateDigest: await computeOAuthStateDigest(sealedState),
		});
		expect(opened.ok && opened.stateDigest).toMatch(/^[0-9a-f]{64}$/u);
	});

	it('refuses a state whose ciphertext was altered by one bit (forged)', async () => {
		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState: flipCiphertextBit(await sealOAuthStateV1(keyRing, statePayload)),
			sessionPersonId: alice,
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'forged' });
	});

	it('refuses a state sealed by a different MCP_VAULT_KEKS with the same generation (forged)', async () => {
		// Arrange: an attacker-held ring with the same generation number and id.
		const attackerRing = { writeKey: syntheticKek(2, 123), readKeys: [] };
		const sealedState = await sealOAuthStateV1(attackerRing, statePayload);

		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState,
			sessionPersonId: alice,
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'forged' });
	});

	it('refuses a poll capability presented as callback state (purpose separation)', async () => {
		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState: (await samplePollCapability()).replace(/^pcv1\./u, 'osv1.'),
			sessionPersonId: alice,
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'forged' });
	});

	it('refuses a callback whose session belongs to another person (swapped person_id)', async () => {
		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState: await sealOAuthStateV1(keyRing, statePayload),
			sessionPersonId: bob,
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'person_mismatch' });
	});

	it('refuses an expired state at exactly its expiry', async () => {
		// Act
		const opened = await openOAuthStateV1({
			keyRing,
			sealedState: await sealOAuthStateV1(keyRing, statePayload),
			sessionPersonId: alice,
			nowMs: statePayload.expiresAtMs,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'expired' });
	});

	it('refuses a state sealed under a generation the ring has retired', async () => {
		// Arrange
		const sealedState = await sealOAuthStateV1(syntheticKeyRing(1), statePayload);

		// Act
		const opened = await openOAuthStateV1({
			keyRing: syntheticKeyRing(2),
			sealedState,
			sessionPersonId: alice,
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'unknown_key_generation' });
	});
});

describe('poll/v1', () => {
	const request = {
		keyRing,
		requestedMethod: 'pollDecision',
		operationId: operationOne,
		workspaceId: workspaceW,
		claimedOrgId: null,
		nowMs: 360_000,
	};

	it('authenticates org, workspace, operation and Central poll token past the 300s JWT expiry', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: await samplePollCapability(),
		});

		// Assert
		expect(opened).toEqual({
			ok: true,
			capability: {
				orgId: orgA,
				workspaceId: workspaceW,
				operationId: operationOne,
				principal: 'machine-session-7',
				centralPollToken: 'central-poll-token-1',
				expiresAtMs: 400_000,
				method: 'pollDecision',
			},
		});
	});

	it('refuses EvaluateAndStart or any method other than pollDecision', async () => {
		// Arrange
		const pollCapability = await samplePollCapability();

		// Act
		const evaluate = await openPollCapabilityV1({
			...request,
			pollCapability,
			requestedMethod: 'EvaluateAndStart',
		});
		const listTools = await openPollCapabilityV1({
			...request,
			pollCapability,
			requestedMethod: 'tools/list',
		});

		// Assert
		expect(evaluate).toEqual({ ok: false, reason: 'wrong_method' });
		expect(listTools).toEqual({ ok: false, reason: 'wrong_method' });
	});

	it('refuses a capability for another operation (swapped op_id)', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: await samplePollCapability(),
			operationId: operationTwo,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'operation_mismatch' });
	});

	it('refuses a Portal-claimed org that differs from the sealed org (forged org_id claim)', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: await samplePollCapability(),
			claimedOrgId: orgB,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'org_mismatch' });
	});

	it('refuses a capability whose sealed bytes were edited to change its org (forged)', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: flipCiphertextBit(await samplePollCapability()),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'forged' });
	});

	it('refuses a capability presented on another workspace route', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: await samplePollCapability(),
			workspaceId: '01900000-0000-7000-8000-00000000a6a6',
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'workspace_mismatch' });
	});

	it('refuses an expired capability at exactly its expiry', async () => {
		// Act
		const opened = await openPollCapabilityV1({
			...request,
			pollCapability: await samplePollCapability(360_000),
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'expired' });
	});

	it('refuses a capability sealed under a generation the ring no longer holds', async () => {
		// Arrange
		const oldCapability = await sealPollCapabilityV1(syntheticKeyRing(1), {
			orgId: orgA,
			workspaceId: workspaceW,
			operationId: operationOne,
			principal: 'machine-session-7',
			centralPollToken: 'central-poll-token-1',
			expiresAtMs: 400_000,
		});

		// Act
		const opened = await openPollCapabilityV1({
			...request,
			keyRing: syntheticKeyRing(2),
			pollCapability: oldCapability,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'unknown_key_generation' });
	});
});
