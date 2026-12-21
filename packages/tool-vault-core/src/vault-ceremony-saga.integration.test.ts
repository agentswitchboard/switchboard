import {
	accountAccessMachine,
	newAccountAwaitingCeremony,
	type AccountAccessEvent,
	type AccountAccessState,
} from '@agent-collaboration/state-machine-core';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
import {
	accountLinear,
	alice,
	connectorLinear,
	createTemporaryVaultFile,
	credentialMaterial,
	orgB,
	syntheticRootKeyRing,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

const ceremonyFirstConnect = syntheticUuidV7(0xce00);
const ceremonyReconnect = syntheticUuidV7(0xce01);
const ceremonyAfterDisconnect = syntheticUuidV7(0xce02);
const ceremonyOlder = syntheticUuidV7(0xce0a);
const ceremonyNewer = syntheticUuidV7(0xce0b);

/** Central's half of the saga, driven by the shared E4 machine. */
class CentralAccountModel {
	state: AccountAccessState;

	constructor(firstCeremonyId: string) {
		this.state = newAccountAwaitingCeremony(firstCeremonyId);
	}

	apply(event: AccountAccessEvent): ReturnType<typeof accountAccessMachine.transition> {
		const result = accountAccessMachine.transition(this.state, event);
		if (result.ok) this.state = result.state;
		return result;
	}

	startCeremony(ceremonyId: string): { prior: number; target: number } {
		const result = this.apply({ eventTag: 'start_ceremony', ceremonyId });
		const prepared = result.ok
			? result.effects.find((effect) => effect.effectTag === 'ceremony_prepared')
			: undefined;
		if (prepared?.effectTag !== 'ceremony_prepared')
			throw new Error(`Central refused ceremony ${ceremonyId}`);
		return { prior: prepared.expectedPriorGeneration, target: prepared.targetGeneration };
	}

	/** Central's answer to Vault's ActivateAccount call. */
	activate(
		ceremonyId: string,
		prior: number,
		target: number,
	): 'Activated' | 'AlreadyActivated' | 'StaleOrCancelledCeremony' {
		const result = this.apply({
			eventTag: 'activate_account',
			ceremonyId,
			expectedPriorGeneration: prior,
			targetGeneration: target,
		});
		if (!result.ok) return 'StaleOrCancelledCeremony';
		return result.effects.some((effect) => effect.effectTag === 'already_activated')
			? 'AlreadyActivated'
			: 'Activated';
	}

	disconnect(): number {
		const result = this.apply({ eventTag: 'disconnect_account' });
		const purge = result.ok
			? result.effects.find((effect) => effect.effectTag === 'purge_credential')
			: undefined;
		if (purge?.effectTag !== 'purge_credential') throw new Error('Central refused disconnect');
		return purge.disconnectGeneration;
	}
}

let vaultFile: TemporaryVaultFile;
let store: VaultLifecycleStore;
let nowMs: number;

function readCredentialRow(): Record<string, unknown> | undefined {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		const row: unknown = connection
			.prepare('SELECT * FROM vault_credentials WHERE account_id = ?')
			.get(accountLinear);
		return typeof row === 'object' && row !== null ? { ...row } : undefined;
	} finally {
		connection.close();
	}
}

function readCeremonyRow(ceremonyId: string): Record<string, unknown> | undefined {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		const row: unknown = connection
			.prepare('SELECT * FROM vault_oauth_ceremonies WHERE ceremony_id = ?')
			.get(ceremonyId);
		return typeof row === 'object' && row !== null ? { ...row } : undefined;
	} finally {
		connection.close();
	}
}

/** Vault side of steps 3-5: create, consume via the callback, and stage exchanged tokens. */
async function stageCeremony(
	ceremonyId: string,
	generations: { prior: number; target: number },
	accessToken: string,
): Promise<void> {
	nowMs += 1_000;
	const created = await store.createOAuthCeremony({
		ceremonyId,
		personId: alice,
		connectorId: connectorLinear,
		accountId: accountLinear,
		expectedPriorGeneration: generations.prior,
		targetGeneration: generations.target,
		pkceVerifier: `pkce-${ceremonyId}`,
		expiresAtMs: nowMs + 15 * 60_000,
		nowMs,
	});
	if (!created.ok) throw new Error(`create failed: ${created.reason}`);
	const consumed = await store.consumeOAuthCeremony({
		sealedState: created.sealedState,
		sessionPersonId: alice,
		nowMs,
	});
	if (!consumed.ok) throw new Error(`consume failed: ${consumed.reason}`);
	expect(consumed.ceremony.pkceVerifier).toBe(`pkce-${ceremonyId}`);
	const staged = await store.stageOAuthCeremonyResult({
		nowMs,
		ceremonyId,
		material: credentialMaterial(accessToken),
	});
	if (!staged.ok) throw new Error(`stage failed: ${staged.reason}`);
}

async function releasedToken(accountGeneration: number): Promise<string> {
	const released = await store.releaseCredentialForDispatch({
		accountId: accountLinear,
		accountGeneration,
		allowedHosts: ['api.linear.example'],
		targetHost: 'api.linear.example',
	});
	return released.ok ? released.credential.accessToken : `refused:${released.reason}`;
}

/** Connects the account for the first time: generation 0 -> 1 with token `first-token`. */
async function connectFirstTime(central: CentralAccountModel): Promise<void> {
	await stageCeremony(ceremonyFirstConnect, { prior: 0, target: 1 }, 'first-token');
	expect(central.activate(ceremonyFirstConnect, 0, 1)).toBe('Activated');
	expect(
		await store.promoteOAuthCeremonyResult({ ceremonyId: ceremonyFirstConnect, nowMs }),
	).toEqual({
		ok: true,
		outcome: 'promoted',
	});
}

beforeEach(() => {
	vaultFile = createTemporaryVaultFile();
	store = vaultFile.open(syntheticRootKeyRing(1)).store;
	nowMs = 1_000_000;
	expect(store.inspectOrgKeyLifecycle()).toEqual({ state: 'uninitialized' });
});

afterEach(() => {
	vaultFile.dispose();
});

describe('ceremony-fenced connect saga on better-sqlite3', () => {
	it('bootstraps all six tables on an empty store from the clean-start DDL', () => {
		// Act
		const connection = new Database(vaultFile.filePath, { readonly: true });
		const tables = connection
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'vault_%' OR name='org_encryption_keys') ORDER BY name",
			)
			.all();
		connection.close();

		// Assert
		expect(tables).toEqual([
			{ name: 'org_encryption_keys' },
			{ name: 'vault_credentials' },
			{ name: 'vault_oauth_ceremonies' },
			{ name: 'vault_oauth_clients' },
			{ name: 'vault_org_metadata' },
			{ name: 'vault_outbound_audit' },
		]);
	});

	it('refuses a replayed callback state digest after the ceremony was consumed once', async () => {
		// Arrange
		const created = await store.createOAuthCeremony({
			ceremonyId: syntheticUuidV7(0xce0c),
			personId: alice,
			connectorId: connectorLinear,
			accountId: accountLinear,
			expectedPriorGeneration: 0,
			targetGeneration: 1,
			pkceVerifier: 'pkce-replay',
			expiresAtMs: nowMs + 60_000,
			nowMs,
		});
		if (!created.ok) throw new Error(created.reason);
		const first = await store.consumeOAuthCeremony({
			sealedState: created.sealedState,
			sessionPersonId: alice,
			nowMs,
		});

		// Act
		const replay = await store.consumeOAuthCeremony({
			sealedState: created.sealedState,
			sessionPersonId: alice,
			nowMs,
		});

		// Assert
		expect(first.ok).toBe(true);
		expect(replay).toEqual({ ok: false, reason: 'replayed_or_unknown' });
	});

	it('refuses callback state minted for Org A when it reaches Org B’s vault', async () => {
		// Arrange
		const created = await store.createOAuthCeremony({
			ceremonyId: syntheticUuidV7(0xce0d),
			personId: alice,
			connectorId: connectorLinear,
			accountId: accountLinear,
			expectedPriorGeneration: 0,
			targetGeneration: 1,
			pkceVerifier: 'pkce-cross',
			expiresAtMs: nowMs + 60_000,
			nowMs,
		});
		if (!created.ok) throw new Error(created.reason);
		const orgBStore = vaultFile.open(syntheticRootKeyRing(1), orgB).store;

		// Act
		const consumed = await orgBStore.consumeOAuthCeremony({
			sealedState: created.sealedState,
			sessionPersonId: alice,
			nowMs,
		});

		// Assert
		expect(consumed).toEqual({ ok: false, reason: 'org_mismatch' });
	});

	it('(a) reconnect staged, then disconnect + purge, then the stale ceremony is cancelled and the account stays purged', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const reconnect = central.startCeremony(ceremonyReconnect);
		await stageCeremony(ceremonyReconnect, reconnect, 'reconnect-token');
		const disconnectGeneration = central.disconnect();

		// Act
		const purged = store.purgeCredential({ accountId: accountLinear, disconnectGeneration, nowMs });
		const answer = central.activate(ceremonyReconnect, reconnect.prior, reconnect.target);
		const cancelled = store.cancelOAuthCeremony({ ceremonyId: ceremonyReconnect });
		const promoteAfterCancel = await store.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyReconnect,
			nowMs,
		});

		// Assert
		expect(reconnect.target).toBe(disconnectGeneration);
		expect(purged).toBe('purged');
		expect(answer).toBe('StaleOrCancelledCeremony');
		expect(cancelled).toEqual({ ok: true, outcome: 'cancelled' });
		expect(promoteAfterCancel).toEqual({ ok: false, reason: 'not_pending' });
		expect(readCeremonyRow(ceremonyReconnect)).toMatchObject({
			central_sync_state: 'cancelled',
			sealed_result_env: null,
		});
		expect(readCredentialRow()).toMatchObject({
			account_generation: disconnectGeneration,
			sealed_credential_env: null,
		});
		expect(store.listCeremoniesPendingCentralSync()).toEqual([]);
		expect(await releasedToken(disconnectGeneration)).toBe('refused:purged');
	});

	it('(a) a promotion that races past the purge is a no-op over the disconnect tombstone', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const reconnect = central.startCeremony(ceremonyReconnect);
		await stageCeremony(ceremonyReconnect, reconnect, 'reconnect-token');
		const disconnectGeneration = central.disconnect();
		store.purgeCredential({ accountId: accountLinear, disconnectGeneration, nowMs });

		// Act: a buggy caller promotes without Central's ack.
		const promoted = await store.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyReconnect,
			nowMs,
		});

		// Assert
		expect(promoted).toEqual({ ok: true, outcome: 'superseded_no_op' });
		expect(readCredentialRow()).toMatchObject({
			account_generation: disconnectGeneration,
			sealed_credential_env: null,
		});
		expect(readCeremonyRow(ceremonyReconnect)).toMatchObject({
			central_sync_state: 'cancelled',
			sealed_result_env: null,
		});
	});

	it('(b) a lost activation ack is retried to AlreadyActivated and promotes exactly once', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const reconnect = central.startCeremony(ceremonyReconnect);
		await stageCeremony(ceremonyReconnect, reconnect, 'reconnect-token');
		expect(central.activate(ceremonyReconnect, reconnect.prior, reconnect.target)).toBe(
			'Activated',
		);
		// The ack is lost: Vault never promoted, the ceremony is still pending its retry.
		expect(store.listCeremoniesPendingCentralSync()).toEqual([ceremonyReconnect]);

		// Act
		const retryAnswer = central.activate(ceremonyReconnect, reconnect.prior, reconnect.target);
		const firstPromotion = await store.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyReconnect,
			nowMs,
		});
		const rowAfterFirst = readCredentialRow();
		const secondAnswer = central.activate(ceremonyReconnect, reconnect.prior, reconnect.target);
		const secondPromotion = await store.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyReconnect,
			nowMs: nowMs + 5,
		});

		// Assert
		expect(retryAnswer).toBe('AlreadyActivated');
		expect(secondAnswer).toBe('AlreadyActivated');
		expect(firstPromotion).toEqual({ ok: true, outcome: 'promoted' });
		expect(secondPromotion).toEqual({ ok: true, outcome: 'already_promoted' });
		expect(readCredentialRow()).toEqual(rowAfterFirst);
		expect(rowAfterFirst).toMatchObject({ account_generation: 2, credential_version: 1 });
		expect(await releasedToken(2)).toBe('reconnect-token');
	});

	it('(c) competing ceremonies: only the newer one activates and the older one never touches it', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const older = central.startCeremony(ceremonyOlder);
		const newer = central.startCeremony(ceremonyNewer);
		await stageCeremony(ceremonyOlder, older, 'older-token');
		await stageCeremony(ceremonyNewer, newer, 'newer-token');
		expect(central.activate(ceremonyNewer, newer.prior, newer.target)).toBe('Activated');
		await store.promoteOAuthCeremonyResult({ ceremonyId: ceremonyNewer, nowMs });
		const liveRow = readCredentialRow();

		// Act
		const olderAnswer = central.activate(ceremonyOlder, older.prior, older.target);
		const olderPromoted = await store.promoteOAuthCeremonyResult({
			ceremonyId: ceremonyOlder,
			nowMs: nowMs + 1,
		});
		const olderCancelled = store.cancelOAuthCeremony({ ceremonyId: ceremonyOlder });

		// Assert
		expect(older.target).toBe(newer.target);
		expect(olderAnswer).toBe('StaleOrCancelledCeremony');
		expect(olderPromoted).toEqual({ ok: true, outcome: 'superseded_no_op' });
		expect(olderCancelled).toEqual({ ok: true, outcome: 'already_terminal' });
		expect(readCredentialRow()).toEqual(liveRow);
		expect(await releasedToken(newer.target)).toBe('newer-token');
	});

	it('(d) N02: a held PurgeCredential(A, D) arriving after the D+1 reconnect is superseded_no_op', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const disconnectGeneration = central.disconnect();
		expect(store.purgeCredential({ accountId: accountLinear, disconnectGeneration, nowMs })).toBe(
			'purged',
		);
		central.apply({ eventTag: 'complete_disconnect', disconnectGeneration });
		const reconnect = central.startCeremony(ceremonyAfterDisconnect);
		await stageCeremony(ceremonyAfterDisconnect, reconnect, 'after-reconnect-token');
		expect(central.activate(ceremonyAfterDisconnect, reconnect.prior, reconnect.target)).toBe(
			'Activated',
		);
		await store.promoteOAuthCeremonyResult({ ceremonyId: ceremonyAfterDisconnect, nowMs });
		const reconnectedRow = readCredentialRow();

		// Act: the engine_due_entries retry of the old purge lands late.
		const heldPurge = store.purgeCredential({
			accountId: accountLinear,
			disconnectGeneration,
			nowMs: nowMs + 60_000,
		});

		// Assert
		expect(reconnect.target).toBe(disconnectGeneration + 1);
		expect(heldPurge).toBe('superseded_no_op');
		expect(readCredentialRow()).toEqual(reconnectedRow);
		expect(await releasedToken(disconnectGeneration + 1)).toBe('after-reconnect-token');
	});

	it('(d) the same purge retried at its own generation stays purged (idempotent)', async () => {
		// Arrange
		const central = new CentralAccountModel(ceremonyFirstConnect);
		await connectFirstTime(central);
		const disconnectGeneration = central.disconnect();
		store.purgeCredential({ accountId: accountLinear, disconnectGeneration, nowMs });

		// Act
		const retried = store.purgeCredential({
			accountId: accountLinear,
			disconnectGeneration,
			nowMs: nowMs + 1,
		});

		// Assert
		expect(retried).toBe('purged');
		expect(readCredentialRow()).toMatchObject({
			account_generation: disconnectGeneration,
			sealed_credential_env: null,
		});
	});
});
