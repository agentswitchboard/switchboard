import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { VaultLifecycleStore } from '#tool-vault-core/vault-lifecycle-store';
import {
	accountLinear,
	alice,
	connectorLinear,
	createTemporaryVaultFile,
	credentialMaterial,
	syntheticRootKeyRing,
	syntheticUuidV7,
	type TemporaryVaultFile,
} from '#tool-vault-core/vault-store-test-fixture';

/** An entity id the store must refuse: a UUIDv4, valid UUID syntax but not D10's UUIDv7. */
const uuidV4 = '3b241101-e2bb-4255-8caf-4136c566a962';
const nowMs = 3_000_000;

let vaultFile: TemporaryVaultFile;
let store: VaultLifecycleStore;

function countRows(table: string): number {
	const connection = new Database(vaultFile.filePath, { readonly: true });
	try {
		const row: unknown = connection.prepare(`SELECT count(*) AS rows FROM ${table}`).get();
		const columns: Record<string, unknown> =
			typeof row === 'object' && row !== null ? { ...row } : {};
		return typeof columns.rows === 'number' ? columns.rows : -1;
	} finally {
		connection.close();
	}
}

beforeEach(() => {
	vaultFile = createTemporaryVaultFile();
	store = vaultFile.open(syntheticRootKeyRing(1)).store;
});

afterEach(() => {
	vaultFile.dispose();
});

describe('store entry points refuse non-UUIDv7 entity ids before touching SQLite', () => {
	it('refuses a ceremony whose id is uppercase and writes no row', async () => {
		// Act
		const created = await store.createOAuthCeremony({
			ceremonyId: syntheticUuidV7(0xce00).toUpperCase(),
			personId: alice,
			connectorId: connectorLinear,
			accountId: accountLinear,
			expectedPriorGeneration: 0,
			targetGeneration: 1,
			pkceVerifier: 'pkce',
			expiresAtMs: nowMs + 60_000,
			nowMs,
		});

		// Assert
		expect(created).toEqual({ ok: false, reason: 'invalid_identifier' });
		expect(countRows('vault_oauth_ceremonies')).toBe(0);
	});

	it('refuses stage, promote and cancel for a malformed ceremony id', async () => {
		// Act
		const staged = await store.stageOAuthCeremonyResult({
			nowMs,
			ceremonyId: 'ceremony-connect',
			material: credentialMaterial('token'),
		});
		const stagedForBadOwner = await store.stageOAuthCeremonyResult({
			nowMs,
			ceremonyId: syntheticUuidV7(0xce00),
			material: credentialMaterial('token', { ownerPersonId: uuidV4 }),
		});
		const promoted = await store.promoteOAuthCeremonyResult({ ceremonyId: '', nowMs });
		const cancelled = store.cancelOAuthCeremony({ ceremonyId: uuidV4 });

		// Assert
		expect([staged, stagedForBadOwner, promoted, cancelled]).toEqual([
			{ ok: false, reason: 'invalid_identifier' },
			{ ok: false, reason: 'invalid_identifier' },
			{ ok: false, reason: 'invalid_identifier' },
			{ ok: false, reason: 'invalid_identifier' },
		]);
	});

	it('refuses credential operations for a UUIDv4 account or lease id and writes no tombstone', async () => {
		// Act
		const purged = store.purgeCredential({
			accountId: uuidV4,
			disconnectGeneration: 1,
			nowMs,
		});
		const lease = store.acquireRefreshLease({
			accountId: accountLinear,
			accountGeneration: 1,
			refreshLeaseId: 'lease-a',
			leaseDurationMs: 30_000,
			nowMs,
		});
		const written = await store.writeRefreshedCredential({
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + 30_000,
			accountId: accountLinear,
			accountGeneration: 1,
			refreshLeaseId: uuidV4,
			refreshed: { accessToken: 'token', refreshToken: null, accessExpiresAtMs: null },
			nowMs,
		});
		const failure = store.recordRefreshFailure({
			expectedCredentialVersion: 1,
			expectedLeaseExpiresAt: nowMs + 30_000,
			accountId: uuidV4,
			accountGeneration: 1,
			refreshLeaseId: syntheticUuidV7(0x1ea0a),
			failure: 'invalid_grant',
			nowMs,
		});
		const acknowledged = store.acknowledgeHealthProjection({
			accountId: uuidV4,
			accountGeneration: 1,
			projection: 'degraded',
		});
		const released = await store.releaseCredentialForDispatch({
			accountId: accountLinear.toUpperCase(),
			accountGeneration: 1,
			allowedHosts: ['api.linear.example'],
			targetHost: 'api.linear.example',
		});

		// Assert
		expect([purged, lease, failure, acknowledged]).toEqual([
			'invalid_identifier',
			'invalid_identifier',
			'invalid_identifier',
			'invalid_identifier',
		]);
		expect(written).toEqual({ ok: false, reason: 'invalid_identifier' });
		expect(released).toEqual({ ok: false, reason: 'invalid_identifier' });
		expect(countRows('vault_credentials')).toBe(0);
	});

	it('refuses an audit row whose dispatch, operation, account or workspace id is not UUIDv7', () => {
		// Arrange
		const valid = {
			dispatchId: syntheticUuidV7(0xd1),
			operationId: syntheticUuidV7(0xe1),
			accountId: accountLinear,
			workspaceId: syntheticUuidV7(0x5a),
			targetHost: 'mcp.linear.app',
			httpStatus: 200,
			outcome: 'dispatched' as const,
			recordedAtMs: nowMs,
		};

		// Act
		const refused = [
			store.recordOutboundAudit({ ...valid, dispatchId: 'dispatch-1' }),
			store.recordOutboundAudit({ ...valid, operationId: uuidV4 }),
			store.recordOutboundAudit({ ...valid, accountId: '' }),
			store.recordOutboundAudit({ ...valid, workspaceId: valid.workspaceId.toUpperCase() }),
		];
		const recordedWithoutAccount = store.recordOutboundAudit({ ...valid, accountId: null });

		// Assert
		expect(refused).toEqual([
			'invalid_identifier',
			'invalid_identifier',
			'invalid_identifier',
			'invalid_identifier',
		]);
		expect(recordedWithoutAccount).toBe('recorded');
		expect(countRows('vault_outbound_audit')).toBe(1);
	});

	it('refuses OAuth client writes and reads with a non-UUIDv7 client or connector id', async () => {
		// Act
		const saved = await store.saveOAuthClient({
			client: {
				clientConfigId: 'client-linear',
				connectorId: connectorLinear,
				clientMode: 'org_byo_app',
				allowedHosts: ['api.linear.example'],
				issuerUrl: 'https://linear.example',
				tokenEndpointUrl: 'https://api.linear.example/oauth/token',
				clientId: 'linear-client-id',
				clientSecret: 'secret',
			},
			nowMs,
		});
		const read = await store.readOAuthClient({ connectorId: uuidV4 });

		// Assert
		expect(saved).toEqual({ ok: false, reason: 'invalid_identifier' });
		expect(read).toEqual({ ok: false, reason: 'invalid_identifier' });
		expect(countRows('vault_oauth_clients')).toBe(0);
	});

	it('refuses to initialize a store whose org id is not a UUIDv7', async () => {
		// Arrange
		const otherFile = createTemporaryVaultFile();
		const badOrgStore = otherFile.open(syntheticRootKeyRing(1), 'org-a').store;

		// Act
		const initialized = await badOrgStore.initializeOrgKey({ nowMs });
		otherFile.dispose();

		// Assert
		expect(initialized).toEqual({ ok: false, reason: 'invalid_identifier' });
	});
});

describe('OAuth client API host boundary', () => {
	const client = {
		clientConfigId: syntheticUuidV7(702),
		connectorId: connectorLinear,
		clientMode: 'platform_app',
		issuerUrl: 'https://oauth.example.invalid',
		tokenEndpointUrl: 'https://oauth.example.invalid/token',
		clientId: 'fixture-client',
		clientSecret: null,
	} as const;
	const longestHost = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
	const saveClientHosts = (
		allowedHosts: readonly string[],
	): ReturnType<VaultLifecycleStore['saveOAuthClient']> =>
		store.saveOAuthClient({ client: { ...client, allowedHosts }, nowMs });
	it.each(
		[
			[],
			[''],
			['bad_label.invalid'],
			['-leading.example'],
			['trailing-.example'],
			['bad..example'],
			['a'.repeat(64) + '.invalid'],
			[longestHost + 'e'],
			['https://api.example.invalid'],
			['api.example.invalid/path'],
			['user@api.example.invalid'],
			['api.example.invalid:443'],
			[' api.example.invalid'],
			['api.example.invalid '],
			['good.invalid', 'a b.example'],
		].map((allowedHosts) => ({ allowedHosts })),
	)('refuses invalid client hosts $allowedHosts without a write', async ({ allowedHosts }) => {
		const result = await store.saveOAuthClient({ client: { ...client, allowedHosts }, nowMs });
		expect(result).toEqual({ ok: false, reason: 'invalid_allowed_hosts' });
		expect(countRows('vault_oauth_clients')).toBe(0);
	});

	it('stores canonical API hosts on insert and replacement and preserves them after invalid edits', async () => {
		const connection = new Database(vaultFile.filePath);
		try {
			const stored = connection.prepare('SELECT allowed_hosts_json FROM vault_oauth_clients');
			expect(await saveClientHosts(['Z.example', 'API.example.invalid', 'z.EXAMPLE'])).toEqual({
				ok: true,
			});
			expect(stored.get()).toEqual({ allowed_hosts_json: '["api.example.invalid","z.example"]' });
			expect(await saveClientHosts([longestHost, 'A.EXAMPLE', 'a.example'])).toEqual({ ok: true });
			expect(await saveClientHosts([])).toEqual({ ok: false, reason: 'invalid_allowed_hosts' });
			const allowedHosts = ['a.example', longestHost];
			expect(stored.get()).toEqual({ allowed_hosts_json: JSON.stringify(allowedHosts) });
			const reopened = vaultFile.open(syntheticRootKeyRing(1)).store;
			expect(await reopened.readOAuthClient({ connectorId: connectorLinear })).toEqual({
				ok: true,
				client: { ...client, allowedHosts },
			});
			connection
				.prepare('UPDATE vault_oauth_clients SET allowed_hosts_json = ?')
				.run('["B.example","a.Example","b.example"]');
			expect(await reopened.readOAuthClient({ connectorId: connectorLinear })).toEqual({
				ok: true,
				client: { ...client, allowedHosts: ['a.example', 'b.example'] },
			});
		} finally {
			connection.close();
		}
	});
});
