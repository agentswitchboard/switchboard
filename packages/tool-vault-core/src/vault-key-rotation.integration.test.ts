import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeBase64Url } from '#tool-vault-core/vault-byte-encoding';
import {
	computeKekVerifierV1,
	readVaultEnvelopeKekGeneration,
} from '#tool-vault-core/vault-envelope-crypto';
import { parseVaultKekRing, type VaultKekRing } from '#tool-vault-core/vault-kek-ring';
import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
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

const startMs = 5_000_000;
const pollCapabilityLifetimeMs = 20 * 60_000;
const ringOne = syntheticKeyRing(1);
const ringTwo = syntheticKeyRing(2, [1]);
const ceremonyConnect = syntheticUuidV7(0xce00);
const ceremonyInFlight = syntheticUuidV7(0xce01);
const ceremonyStaged = syntheticUuidV7(0xce02);
const ceremonyConsumedUnstaged = syntheticUuidV7(0xce03);
const ceremonyStaleWriter = syntheticUuidV7(0xce04);
const clientLinear = syntheticUuidV7(0xc11e);
const leaseStale = syntheticUuidV7(0x1ea05);
let vaultFile: TemporaryVaultFile;

/** Creates and consumes one ceremony, leaving it ready to stage exchanged tokens. */
async function consumeCeremony(
	store: VaultLifecycleStore,
	ceremony: { ceremonyId: string; prior: number; target: number; nowMs: number },
): Promise<void> {
	const created = await store.createOAuthCeremony({
		ceremonyId: ceremony.ceremonyId,
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		expectedPriorGeneration: ceremony.prior,
		targetGeneration: ceremony.target,
		pkceVerifier: `pkce-${ceremony.ceremonyId}`,
		expiresAtMs: ceremony.nowMs + 900_000,
		nowMs: ceremony.nowMs,
	});
	if (!created.ok) throw new Error(created.reason);
	const consumed = await store.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: alice,
		nowMs: ceremony.nowMs,
	});
	if (!consumed.ok) throw new Error(consumed.reason);
}

/** Connects at generation 1, then stages (unacknowledged) a reconnect to generation 2. */
async function connectAndStageReconnect(store: VaultLifecycleStore): Promise<void> {
	await consumeCeremony(store, {
		ceremonyId: ceremonyConnect,
		prior: 0,
		target: 1,
		nowMs: startMs,
	});
	await store.stageOAuthCeremonyResult({
		ceremonyId: ceremonyConnect,
		material: credentialMaterial('token-gen1'),
	});
	await store.promoteOAuthCeremonyResult({ ceremonyId: ceremonyConnect, nowMs: startMs });
	await consumeCeremony(store, { ceremonyId: ceremonyStaged, prior: 1, target: 2, nowMs: startMs });
	const staged = await store.stageOAuthCeremonyResult({
		ceremonyId: ceremonyStaged,
		material: credentialMaterial('token-gen2'),
	});
	if (!staged.ok) throw new Error(staged.reason);
}

/** The staged ceremony's sync state, row KEK generation and its staged envelope's generation. */
function readStagedCeremony(ceremonyId: string): Record<string, unknown> {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		const row: unknown = connection
			.prepare(
				'SELECT central_sync_state, kek_generation, sealed_result_env FROM vault_oauth_ceremonies WHERE ceremony_id = ?',
			)
			.get(ceremonyId);
		if (typeof row !== 'object' || row === null) return {};
		const columns: Record<string, unknown> = { ...row };
		const envelope = columns.sealed_result_env;
		return {
			central_sync_state: columns.central_sync_state,
			kek_generation: columns.kek_generation,
			staged_envelope_generation:
				envelope instanceof Uint8Array ? readVaultEnvelopeKekGeneration(envelope) : null,
		};
	} finally {
		connection.close();
	}
}

interface SerializedKek {
	readonly kekId: string;
	readonly kekGen: number;
	readonly key: string;
}

/** One `MCP_VAULT_KEKS` entry; `seed` varies the key bytes for a same-id, wrong-key ring. */
function serializedKek(kekId: string, kekGen: number, seed: number = kekGen): SerializedKek {
	return { kekId, kekGen, key: encodeBase64Url(syntheticKek(kekGen, seed).keyMaterial) };
}

function parsedKeyRing(
	writeKey: SerializedKek,
	readKeys: readonly SerializedKek[] = [],
): VaultKekRing {
	const parsed = parseVaultKekRing(JSON.stringify({ writeKey, readKeys }));
	if (!parsed.ok) throw new Error(parsed.reason);
	return parsed.keyRing;
}

/** Another instance advancing the commit floor to generation 2, as its boot would. */
function advanceCommitFloorToGenerationTwo(generationTwoVerifier: string): void {
	const connection = new Database(vaultFile.filePath);
	try {
		connection
			.prepare(
				'UPDATE vault_kek_commit_floor SET kek_commit_floor_generation = 2, kek_verifier_v1 = ?, needs_resweep = 1',
			)
			.run(generationTwoVerifier);
	} finally {
		connection.close();
	}
}

/** Writes one row into each of the three secret-bearing tables under the given store's key. */
async function seedThreeTables(store: VaultLifecycleStore): Promise<{ inFlightState: string }> {
	await consumeCeremony(store, {
		ceremonyId: ceremonyConnect,
		prior: 0,
		target: 1,
		nowMs: startMs,
	});
	await store.stageOAuthCeremonyResult({
		ceremonyId: ceremonyConnect,
		material: credentialMaterial('token-gen1'),
	});
	await store.promoteOAuthCeremonyResult({ ceremonyId: ceremonyConnect, nowMs: startMs });
	await store.saveOAuthClient({
		client: {
			clientConfigId: clientLinear,
			connectorId: connectorLinear,
			clientMode: 'org_byo_app',
			allowedHosts: ['api.linear.example'],
			issuerUrl: 'https://linear.example',
			tokenEndpointUrl: 'https://api.linear.example/oauth/token',
			clientId: 'linear-client-id',
			clientSecret: 'linear-client-secret',
		},
		nowMs: startMs,
	});
	const inFlight = await store.createOAuthCeremony({
		ceremonyId: ceremonyInFlight,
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

	it('parses, boots, reboots and rotates with dotted KEK ids, and still refuses wrong key bytes', async () => {
		// Arrange: rings come through the real MCP_VAULT_KEKS parser, which accepts `.` in ids.
		const dottedOne = parsedKeyRing(serializedKek('rotation.key', 1));
		const dottedTwo = parsedKeyRing(serializedKek('kek_2026.v1-a', 2), [
			serializedKek('rotation.key', 1),
		]);
		const wrongBytesTwo = parsedKeyRing(serializedKek('kek_2026.v1-a', 2, 99), [
			serializedKek('rotation.key', 1),
		]);
		const firstInstance = vaultFile.open(dottedOne).store;

		// Act
		const initialBoot = await firstInstance.bootKeyRing(startMs);
		await seedThreeTables(firstInstance);
		const repeatBoot = await vaultFile.open(dottedOne).store.bootKeyRing(startMs + 1);
		const rotatingInstance = vaultFile.open(dottedTwo).store;
		const rotationBoot = await rotatingInstance.bootKeyRing(startMs + 2);
		const swept = await rotatingInstance.sweepKekRotation({ batchSize: 10, nowMs: startMs + 3 });
		const rotatedRepeatBoot = await vaultFile.open(dottedTwo).store.bootKeyRing(startMs + 4);
		const wrongBytesBoot = await vaultFile.open(wrongBytesTwo).store.bootKeyRing(startMs + 5);

		// Assert
		expect(initialBoot).toEqual({
			ok: true,
			status: 'initialized',
			floorGeneration: 1,
			needsResweep: false,
		});
		expect(repeatBoot).toEqual({
			ok: true,
			status: 'ready',
			floorGeneration: 1,
			needsResweep: false,
		});
		expect(rotationBoot).toEqual({
			ok: true,
			status: 'rotation_started',
			floorGeneration: 2,
			needsResweep: true,
		});
		expect(swept).toMatchObject({ ok: true, unreadableRows: 0, completed: true });
		expect(rotatedRepeatBoot).toEqual({
			ok: true,
			status: 'ready',
			floorGeneration: 2,
			needsResweep: false,
		});
		expect(wrongBytesBoot).toEqual({ ok: false, reason: 'kek_verifier_mismatch' });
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
			refreshLeaseId: leaseStale,
			leaseDurationMs: 30_000,
			nowMs: startMs + 2,
		});

		// Act
		const reboot = await staleInstance.bootKeyRing(startMs + 2);
		const ceremony = await staleInstance.createOAuthCeremony({
			ceremonyId: ceremonyStaleWriter,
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
			refreshLeaseId: leaseStale,
			refreshed: { accessToken: 'stale-writer-token', refreshToken: null, accessExpiresAtMs: null },
			nowMs: startMs + 3,
		});
		const client = await staleInstance.saveOAuthClient({
			client: {
				clientConfigId: clientLinear,
				connectorId: connectorLinear,
				clientMode: 'org_byo_app',
				allowedHosts: ['api.linear.example'],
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

	it('refuses a stale instance staging or promoting a ceremony below the floor', async () => {
		// Arrange
		const staleInstance = vaultFile.open(ringOne).store;
		await staleInstance.bootKeyRing(startMs);
		await connectAndStageReconnect(staleInstance);
		await consumeCeremony(staleInstance, {
			ceremonyId: ceremonyConsumedUnstaged,
			prior: 1,
			target: 2,
			nowMs: startMs,
		});
		await vaultFile.open(ringTwo).store.bootKeyRing(startMs + 1);

		// Act
		const staged = await staleInstance.stageOAuthCeremonyResult({
			ceremonyId: ceremonyConsumedUnstaged,
			material: credentialMaterial('stale-stage-token'),
		});
		const promoted = await staleInstance.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyStaged,
			nowMs: startMs + 2,
		});

		// Assert
		expect(staged).toEqual({ ok: false, reason: 'stale_writer' });
		expect(promoted).toEqual({ ok: false, reason: 'stale_writer' });
		expect(readStagedCeremony(ceremonyConsumedUnstaged)).toEqual({
			central_sync_state: 'none',
			kek_generation: 1,
			staged_envelope_generation: null,
		});
		expect(readStagedCeremony(ceremonyStaged)).toMatchObject({ central_sync_state: 'pending' });
	});

	it('refuses a stage whose commit lands after another instance advanced the floor mid-seal', async () => {
		// Arrange: the stage reads (transaction 1), seals under generation 1, then commits (2).
		const setupInstance = vaultFile.open(ringOne).store;
		await setupInstance.bootKeyRing(startMs);
		await consumeCeremony(setupInstance, {
			ceremonyId: ceremonyConsumedUnstaged,
			prior: 0,
			target: 1,
			nowMs: startMs,
		});
		const generationTwoVerifier = await computeKekVerifierV1(syntheticKek(2), orgA);
		let floorAdvanced = false;
		const heldWriter = vaultFile.openIntercepted(ringOne, (transactionNumber) => {
			if (transactionNumber === 2) {
				advanceCommitFloorToGenerationTwo(generationTwoVerifier);
				floorAdvanced = true;
			}
		});

		// Act
		const staged = await heldWriter.stageOAuthCeremonyResult({
			ceremonyId: ceremonyConsumedUnstaged,
			material: credentialMaterial('held-stage-token'),
		});
		const rotatedBoot = await vaultFile.open(ringTwo).store.bootKeyRing(startMs + 1);

		// Assert
		expect(floorAdvanced).toBe(true);
		expect(staged).toEqual({ ok: false, reason: 'stale_writer' });
		expect(readStagedCeremony(ceremonyConsumedUnstaged)).toEqual({
			central_sync_state: 'none',
			kek_generation: 1,
			staged_envelope_generation: null,
		});
		expect(rotatedBoot).toEqual({
			ok: true,
			status: 'ready',
			floorGeneration: 2,
			needsResweep: true,
		});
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
		expect(client.ok && client.client.allowedHosts).toEqual(['api.linear.example']);
	});

	it('carries a consumed, staged, unacknowledged ceremony through an interrupted rotation and promotes it under the generation-2-only ring', async () => {
		// Arrange
		const firstInstance = vaultFile.open(ringOne).store;
		await firstInstance.bootKeyRing(startMs);
		await connectAndStageReconnect(firstInstance);
		const stagedBeforeRotation = readStagedCeremony(ceremonyStaged);
		await vaultFile.open(ringTwo).store.bootKeyRing(startMs + 1_000);

		// Act: one row per batch, the process dies, a fresh instance resumes the sweep.
		const partial = await vaultFile
			.open(ringTwo)
			.store.sweepKekRotation({ batchSize: 1, nowMs: startMs + 2_000 });
		const stagedMidSweep = readStagedCeremony(ceremonyStaged);
		const resumedInstance = vaultFile.open(ringTwo).store;
		await resumedInstance.bootKeyRing(startMs + 3_000);
		const resumed = await resumedInstance.sweepKekRotation({
			batchSize: 10,
			nowMs: startMs + 4_000,
		});
		const stagedAfterSweep = readStagedCeremony(ceremonyStaged);
		const retire = resumedInstance.canRetireKek({
			kekGen: 1,
			nowMs: startMs + 10_000 + pollCapabilityLifetimeMs,
			pollCapabilityLifetimeMs,
		});
		const generationTwoOnly = vaultFile.open(syntheticKeyRing(2)).store;
		const promoted = await generationTwoOnly.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyStaged,
			nowMs: startMs + 11_000 + pollCapabilityLifetimeMs,
		});
		const released = await generationTwoOnly.releaseCredentialForDispatch({
			accountId: accountLinear,
			accountGeneration: 2,
			allowedHosts: ['api.linear.example'],
			targetHost: 'api.linear.example',
		});

		// Assert
		expect(stagedBeforeRotation).toEqual({
			central_sync_state: 'pending',
			kek_generation: 1,
			staged_envelope_generation: 1,
		});
		expect(partial).toMatchObject({ ok: true, completed: false });
		expect(stagedMidSweep).toEqual(stagedBeforeRotation);
		expect(resumed).toMatchObject({ ok: true, unreadableRows: 0, completed: true });
		expect(stagedAfterSweep).toEqual({
			central_sync_state: 'pending',
			kek_generation: 2,
			staged_envelope_generation: 2,
		});
		expect(retire).toEqual({ retirable: true });
		expect(promoted).toEqual({ ok: true, outcome: 'promoted' });
		expect(released.ok && released.credential.accessToken).toBe('token-gen2');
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
