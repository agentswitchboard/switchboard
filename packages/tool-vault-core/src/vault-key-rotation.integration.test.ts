import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
import {
	accountLinear,
	alice,
	connectorLinear,
	createTemporaryVaultFile,
	credentialMaterial,
	syntheticKek,
	syntheticKeyRing,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

const startMs = 5_000_000;
const pollCapabilityLifetimeMs = 20 * 60_000;
const ringOne = syntheticKeyRing(1);
const ringTwo = syntheticKeyRing(2, [1]);
let vaultFile: TemporaryVaultFile;

/** Writes one row into each of the three secret-bearing tables under the given store's key. */
async function seedThreeTables(store: VaultLifecycleStore): Promise<{ inFlightState: string }> {
	const connect = await store.createOAuthCeremony({
		ceremonyId: 'ceremony-connect',
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		expectedPriorGeneration: 0,
		targetGeneration: 1,
		pkceVerifier: 'pkce-connect',
		expiresAtMs: startMs + 900_000,
		nowMs: startMs,
	});
	if (!connect.ok) throw new Error(connect.reason);
	await store.consumeOAuthCeremony({
		sealedState: connect.sealedState,
		sessionPersonId: alice,
		nowMs: startMs,
	});
	await store.stageOAuthCeremonyResult({
		ceremonyId: 'ceremony-connect',
		material: credentialMaterial('token-gen1'),
	});
	await store.promoteOAuthCeremonyResult({ ceremonyId: 'ceremony-connect', nowMs: startMs });
	await store.saveOAuthClient({
		client: {
			clientConfigId: 'client-linear',
			connectorId: connectorLinear,
			clientMode: 'org_byo_app',
			issuerUrl: 'https://linear.example',
			tokenEndpointUrl: 'https://api.linear.example/oauth/token',
			clientId: 'linear-client-id',
			clientSecret: 'linear-client-secret',
		},
		nowMs: startMs,
	});
	const inFlight = await store.createOAuthCeremony({
		ceremonyId: 'ceremony-in-flight',
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		expectedPriorGeneration: 1,
		targetGeneration: 2,
		pkceVerifier: 'pkce-in-flight',
		expiresAtMs: startMs + 15 * 60_000,
		nowMs: startMs,
	});
	if (!inFlight.ok) throw new Error(inFlight.reason);
	return { inFlightState: inFlight.sealedState };
}

beforeEach(() => {
	vaultFile = createTemporaryVaultFile();
});

afterEach(() => {
	vaultFile.dispose();
});

describe('kek_verifier_v1 boot check', () => {
	it('refuses to boot with MCP_VAULT_KEKS whose key bytes differ from the committed generation', async () => {
		// Arrange
		await vaultFile.open(ringOne).store.bootKeyRing(startMs);
		const wrongRing = { writeKey: syntheticKek(1, 200), readKeys: [] };

		// Act
		const booted = await vaultFile.open(wrongRing).store.bootKeyRing(startMs + 1);

		// Assert
		expect(booted).toEqual({ ok: false, reason: 'kek_verifier_mismatch' });
	});

	it('refuses to advance the floor when the ring lacks the committed generation’s key', async () => {
		// Arrange
		await vaultFile.open(ringOne).store.bootKeyRing(startMs);

		// Act
		const booted = await vaultFile.open(syntheticKeyRing(2)).store.bootKeyRing(startMs + 1);

		// Assert
		expect(booted).toEqual({ ok: false, reason: 'floor_key_missing' });
	});

	it('boots ready again with the same ring', async () => {
		// Arrange
		await vaultFile.open(ringOne).store.bootKeyRing(startMs);

		// Act
		const booted = await vaultFile.open(ringOne).store.bootKeyRing(startMs + 1);

		// Assert
		expect(booted).toEqual({ ok: true, status: 'ready', floorGeneration: 1, needsResweep: false });
	});
});

describe('monotonic kek_commit_floor_generation', () => {
	it('refuses every envelope write from a stale instance once a newer key committed the floor', async () => {
		// Arrange
		const staleInstance = vaultFile.open(ringOne).store;
		await staleInstance.bootKeyRing(startMs);
		await seedThreeTables(staleInstance);
		const rotated = await vaultFile.open(ringTwo).store.bootKeyRing(startMs + 1);
		staleInstance.acquireRefreshLease({
			accountId: accountLinear,
			accountGeneration: 1,
			refreshLeaseId: 'lease-stale',
			leaseDurationMs: 30_000,
			nowMs: startMs + 2,
		});

		// Act
		const reboot = await staleInstance.bootKeyRing(startMs + 2);
		const ceremony = await staleInstance.createOAuthCeremony({
			ceremonyId: 'ceremony-stale-writer',
			personId: alice,
			connectorId: connectorLinear,
			accountId: accountLinear,
			expectedPriorGeneration: 1,
			targetGeneration: 2,
			pkceVerifier: 'pkce-stale',
			expiresAtMs: startMs + 60_000,
			nowMs: startMs + 2,
		});
		const refresh = await staleInstance.writeRefreshedCredential({
			accountId: accountLinear,
			accountGeneration: 1,
			refreshLeaseId: 'lease-stale',
			refreshed: { accessToken: 'stale-writer-token', refreshToken: null, accessExpiresAtMs: null },
			nowMs: startMs + 3,
		});
		const client = await staleInstance.saveOAuthClient({
			client: {
				clientConfigId: 'client-linear',
				connectorId: connectorLinear,
				clientMode: 'org_byo_app',
				issuerUrl: 'https://linear.example',
				tokenEndpointUrl: 'https://api.linear.example/oauth/token',
				clientId: 'linear-client-id',
				clientSecret: 'stale-secret',
			},
			nowMs: startMs + 3,
		});

		// Assert
		expect(rotated).toEqual({
			ok: true,
			status: 'rotation_started',
			floorGeneration: 2,
			needsResweep: true,
		});
		expect(reboot).toEqual({ ok: false, reason: 'stale_writer' });
		expect(ceremony).toEqual({ ok: false, reason: 'stale_writer' });
		expect(refresh).toEqual({ ok: false, reason: 'stale_writer' });
		expect(client).toEqual({ ok: false, reason: 'stale_writer' });
	});
});

describe('resumable three-table KEK rotation', () => {
	it('re-wraps credentials, OAuth clients and an in-flight ceremony across a crash and only then lets the old key retire', async () => {
		// Arrange: generation-1 rows in all three tables, including an unconsumed ceremony.
		const firstInstance = vaultFile.open(ringOne).store;
		await firstInstance.bootKeyRing(startMs);
		const { inFlightState } = await seedThreeTables(firstInstance);
		const rotatingInstance = vaultFile.open(ringTwo).store;
		await rotatingInstance.bootKeyRing(startMs + 1_000);

		// Act 1: one bounded batch reaches the credential and the client, then the process dies.
		const partial = await rotatingInstance.sweepKekRotation({
			batchSize: 2,
			nowMs: startMs + 2_000,
		});
		const retireMidSweep = rotatingInstance.canRetireKek({
			kekGen: 1,
			nowMs: startMs + 3_000,
			pollCapabilityLifetimeMs,
		});

		// Act 2: a fresh instance resumes from the durable needs_resweep flag.
		const resumedInstance = vaultFile.open(ringTwo).store;
		const resumedBoot = await resumedInstance.bootKeyRing(startMs + 4_000);
		const resumed = await resumedInstance.sweepKekRotation({
			batchSize: 10,
			nowMs: startMs + 5_000,
		});
		const retireWithActiveCeremony = resumedInstance.canRetireKek({
			kekGen: 1,
			nowMs: startMs + 6_000,
			pollCapabilityLifetimeMs,
		});
		const consumed = await resumedInstance.consumeOAuthCeremony({
			sealedState: inFlightState,
			sessionPersonId: alice,
			nowMs: startMs + 7_000,
		});
		const retireInsideCapabilityWindow = resumedInstance.canRetireKek({
			kekGen: 1,
			nowMs: startMs + 8_000,
			pollCapabilityLifetimeMs,
		});
		const retireAfterWindow = resumedInstance.canRetireKek({
			kekGen: 1,
			nowMs: startMs + 5_000 + pollCapabilityLifetimeMs,
			pollCapabilityLifetimeMs,
		});

		// Act 3: with generation 1 retired, every row still opens under generation 2 alone.
		const retiredStore = vaultFile.open(syntheticKeyRing(2)).store;
		const retiredBoot = await retiredStore.bootKeyRing(startMs + 6_000 + pollCapabilityLifetimeMs);
		const released = await retiredStore.releaseCredentialForDispatch({
			accountId: accountLinear,
			accountGeneration: 1,
			allowedHosts: ['api.linear.example'],
			targetHost: 'api.linear.example',
		});
		const client = await retiredStore.readOAuthClient({ connectorId: connectorLinear });

		// Assert
		expect(partial).toEqual({
			ok: true,
			rewrapped: { credentials: 1, oauthClients: 1, ceremonies: 0 },
			unreadableRows: 0,
			completed: false,
		});
		expect(retireMidSweep).toEqual({ retirable: false, reason: 'sweep_pending' });
		expect(resumedBoot).toEqual({
			ok: true,
			status: 'ready',
			floorGeneration: 2,
			needsResweep: true,
		});
		expect(resumed).toEqual({
			ok: true,
			rewrapped: { credentials: 0, oauthClients: 0, ceremonies: 2 },
			unreadableRows: 0,
			completed: true,
		});
		expect(retireWithActiveCeremony).toEqual({
			retirable: false,
			reason: 'active_ceremonies',
			activeCeremonies: 1,
		});
		expect(consumed.ok && consumed.ceremony.pkceVerifier).toBe('pkce-in-flight');
		expect(retireInsideCapabilityWindow).toMatchObject({
			retirable: false,
			reason: 'poll_capability_window_open',
		});
		expect(retireAfterWindow).toEqual({ retirable: true });
		expect(retiredBoot).toEqual({
			ok: true,
			status: 'ready',
			floorGeneration: 2,
			needsResweep: false,
		});
		expect(released.ok && released.credential.accessToken).toBe('token-gen1');
		expect(client.ok && client.client.clientSecret).toBe('linear-client-secret');
	});

	it('refuses to sweep with a ring that has not booted its newer write key', async () => {
		// Arrange
		await vaultFile.open(ringOne).store.bootKeyRing(startMs);

		// Act
		const swept = await vaultFile
			.open(ringTwo)
			.store.sweepKekRotation({ batchSize: 5, nowMs: startMs + 1 });

		// Assert
		expect(swept).toEqual({ ok: false, reason: 'boot_required' });
	});
});
