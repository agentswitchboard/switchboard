import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	epochMillisecondsSchema,
	signInSchema,
	type SignInClock,
	type SignInDatabase,
} from '@agent-collaboration/sign-in-core';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';

import {
	assertValidSignInSchemaRestoreOrder,
	captureRequestStorageRestoreSql,
	readRequestStorageRowCounts,
	readRequestStorageSnapshot,
	signInSchemaRestoreOrder,
	snapshotDigest,
	wipeAndRestoreRequestStorage,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import { createSoftwareTotpAuthenticator } from '#sign-in-test-support/test-fixtures/software-totp-authenticator';

const migrationsFolder = path.resolve(
	fileURLToPath(new URL('../../../../packages/sign-in-core/drizzle', import.meta.url)),
);

function openMigratedMemoryDatabase(): {
	readonly sqlite: Database.Database;
	readonly database: SignInDatabase;
} {
	const sqlite = new Database(':memory:');
	sqlite.pragma('foreign_keys = ON');
	const database = drizzle(sqlite, { schema: signInSchema });
	migrate(database, { migrationsFolder });
	return { sqlite, database };
}

async function seedComplexRelationalWorld(database: SignInDatabase): Promise<void> {
	const t0 = new Date(1_893_456_000_000);
	const t1 = new Date(1_893_456_300_000);
	const trickyText = `O'Brien; "quoted" \\path\\to\\file\nline2\r\nline3\rbare-cr 🎉日本語 café`;

	await database.insert(signInSchema.user).values([
		{
			id: '0195f000-0000-7000-8000-000000000001',
			name: trickyText,
			email: 'owner@example.invalid',
			emailVerified: true,
			image: null,
			twoFactorEnabled: true,
			secondFactorSetAt: 1_893_456_000_000,
			createdAt: t0,
			updatedAt: t0,
		},
		{
			id: '0195f000-0000-7000-8000-000000000002',
			name: 'NULL',
			email: 'member@example.invalid',
			emailVerified: false,
			image: '',
			twoFactorEnabled: false,
			secondFactorSetAt: null,
			createdAt: t0,
			updatedAt: t1,
		},
	]);

	await database.insert(signInSchema.organization).values({
		id: '0195f000-0000-7000-8000-000000000010',
		name: `Org's "alpha";\nmulti-line`,
		slug: 'org-alpha',
		logo: null,
		createdAt: t0,
		metadata: JSON.stringify({ note: trickyText, empty: '', zero: 0 }),
		fleetState: 'ready',
		fleetStampUnansweredTries: 0,
		fleetStampRefusedTries: 2,
	});

	await database.insert(signInSchema.session).values({
		id: '0195f000-0000-7000-8000-000000000020',
		expiresAt: t1,
		token: `tok'with;semi\nand\\slash`,
		createdAt: t0,
		updatedAt: t0,
		ipAddress: '2001:db8::1',
		userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
		activeOrganizationId: '0195f000-0000-7000-8000-000000000010',
		secondFactorAt: 1_893_456_000_000,
		secondFactorMethod: 'totp',
		userId: '0195f000-0000-7000-8000-000000000001',
	});

	await database.insert(signInSchema.member).values({
		id: '0195f000-0000-7000-8000-000000000030',
		organizationId: '0195f000-0000-7000-8000-000000000010',
		userId: '0195f000-0000-7000-8000-000000000001',
		role: 'owner',
		createdAt: t0,
	});

	await database.insert(signInSchema.invitation).values({
		id: '0195f000-0000-7000-8000-000000000040',
		organizationId: '0195f000-0000-7000-8000-000000000010',
		email: 'member@example.invalid',
		role: 'member',
		status: 'pending',
		expiresAt: t1,
		createdAt: t0,
		inviterId: '0195f000-0000-7000-8000-000000000001',
	});

	await database.insert(signInSchema.twoFactor).values({
		id: '0195f000-0000-7000-8000-000000000050',
		secret: 'encrypted-secret-fixture',
		backupCodes: '["code-1","code-2"]',
		userId: '0195f000-0000-7000-8000-000000000001',
		verified: true,
		failedVerificationCount: 0,
		lockedUntil: null,
	});

	await database.insert(signInSchema.oauthResource).values({
		id: '0195f000-0000-7000-8000-000000000060',
		identifier: 'https://resource.example.invalid/api',
		name: 'Fixture Resource',
		dpopBoundAccessTokensRequired: false,
		disabled: false,
		policyVersion: 1,
	});

	await database.insert(signInSchema.oauthClient).values({
		id: '0195f000-0000-7000-8000-000000000061',
		clientId: 'client-fixture-1',
		userId: '0195f000-0000-7000-8000-000000000001',
		redirectUris: '["http://127.0.0.1/callback"]',
		disabled: false,
		requirePKCE: true,
		dpopBoundAccessTokens: false,
	});

	await database.insert(signInSchema.oauthClientResource).values({
		id: '0195f000-0000-7000-8000-000000000062',
		clientId: 'client-fixture-1',
		resourceId: 'https://resource.example.invalid/api',
	});

	await database.insert(signInSchema.oauthRefreshToken).values({
		id: '0195f000-0000-7000-8000-000000000063',
		token: 'refresh-token-fixture',
		clientId: 'client-fixture-1',
		sessionId: '0195f000-0000-7000-8000-000000000020',
		userId: '0195f000-0000-7000-8000-000000000001',
		expiresAt: t1,
		createdAt: t0,
		scopes: '["openid"]',
	});

	await database.insert(signInSchema.oauthAccessToken).values({
		id: '0195f000-0000-7000-8000-000000000064',
		token: 'access-token-fixture',
		clientId: 'client-fixture-1',
		sessionId: '0195f000-0000-7000-8000-000000000020',
		userId: '0195f000-0000-7000-8000-000000000001',
		refreshId: '0195f000-0000-7000-8000-000000000063',
		expiresAt: t1,
		createdAt: t0,
		scopes: '["openid"]',
	});

	await database.insert(signInSchema.signInAudit).values({
		id: '0195f000-0000-7000-8000-000000000070',
		kind: 'organization',
		organizationId: '0195f000-0000-7000-8000-000000000010',
		actorUserId: '0195f000-0000-7000-8000-000000000001',
		requestId: '0195f000-0000-7000-8000-000000000071',
		phase: 'commit',
		changeKind: 'create',
		targetId: '0195f000-0000-7000-8000-000000000010',
		at: 1_893_456_000_000,
	});

	await database.insert(signInSchema.organizationAuthorizationRevisions).values({
		id: '0195f000-0000-7000-8000-000000000010',
		revision: 1,
		state: 'active',
		permissionPolicyDigest: 'digest-fixture',
		acknowledgedRevision: 1,
		acknowledgedAt: 1_893_456_000_000,
		nextAttemptAt: 1_893_456_000_000,
		createdAt: 1_893_456_000_000,
		updatedAt: 1_893_456_000_000,
	});

	await database.insert(signInSchema.personOrganizationAuthorizationRevisions).values({
		id: '0195f000-0000-7000-8000-000000000080',
		organizationId: '0195f000-0000-7000-8000-000000000010',
		personId: '0195f000-0000-7000-8000-000000000001',
		revision: 1,
		state: 'active',
		acknowledgedRevision: 0,
		acknowledgedAt: null,
		nextAttemptAt: 1_893_456_000_000,
		createdAt: 1_893_456_000_000,
		updatedAt: 1_893_456_000_000,
	});
}

describe('request-storage-snapshot restore helpers', () => {
	it('covers 100% of signInSchema tables in parent-before-child FK order and rejects drift', () => {
		const schemaKeys = Object.keys(signInSchema).toSorted((a, b) => a.localeCompare(b));
		const restoreKeys = [...signInSchemaRestoreOrder].toSorted((a, b) => a.localeCompare(b));
		expect(restoreKeys).toEqual(schemaKeys);
		expect(() => assertValidSignInSchemaRestoreOrder(signInSchemaRestoreOrder)).not.toThrow();

		// Missing table
		expect(() => assertValidSignInSchemaRestoreOrder(signInSchemaRestoreOrder.slice(1))).toThrow(
			/missing/u,
		);
		// Extra table
		expect(() =>
			assertValidSignInSchemaRestoreOrder([...signInSchemaRestoreOrder, 'extraTable']),
		).toThrow(/extra/u);
		// Duplicate table
		expect(() =>
			assertValidSignInSchemaRestoreOrder([...signInSchemaRestoreOrder, 'user']),
		).toThrow(/duplicate/u);
		// Child before parent (session before user)
		const inverted = signInSchemaRestoreOrder.map((key) =>
			key === 'user' ? 'session' : key === 'session' ? 'user' : key,
		);
		expect(() => assertValidSignInSchemaRestoreOrder(inverted)).toThrow(/child/u);
	});

	it('round-trips FK-constrained SQLite rows and special values identically via exec and non-exec paths', async () => {
		const { sqlite, database } = openMigratedMemoryDatabase();
		try {
			await seedComplexRelationalWorld(database);
			const beforeSnapshot = await readRequestStorageSnapshot(database);
			const captured = await captureRequestStorageRestoreSql(database);

			// Every generated statement is strictly single-line so D1 exec() cannot split string literals.
			for (const line of captured.restoreSql.split('\n')) {
				expect(line.startsWith('INSERT INTO "')).toBe(true);
				expect(line.endsWith(';')).toBe(true);
			}

			// Mutate database destructively: insert extra rows and delete existing ones.
			await database.insert(signInSchema.verification).values({
				id: '0195f000-0000-7000-8000-000000000999',
				identifier: 'extra-verification',
				value: '{"extra":true}',
				expiresAt: new Date(1_893_456_999_000),
				createdAt: new Date(1_893_456_000_000),
				updatedAt: new Date(1_893_456_000_000),
			});
			await database.delete(signInSchema.oauthAccessToken);
			await database.delete(signInSchema.signInAudit);
			expect(snapshotDigest(await readRequestStorageSnapshot(database))).not.toBe(
				snapshotDigest(beforeSnapshot),
			);

			// 1) Restore via fast client.exec path with PRAGMA foreign_keys = ON.
			await wipeAndRestoreRequestStorage(database, captured.restoreSql);
			const afterExecSnapshot = await readRequestStorageSnapshot(database);
			expect(afterExecSnapshot).toStrictEqual(beforeSnapshot);
			expect(snapshotDigest(afterExecSnapshot)).toBe(snapshotDigest(beforeSnapshot));
			expect(await readRequestStorageRowCounts(database)).toStrictEqual(captured.rowCounts);
			expect(sqlite.pragma('foreign_key_check')).toEqual([]);

			// 2) Mutate again, then restore via fallback path (no client.exec).
			await database.delete(signInSchema.oauthRefreshToken);
			const databaseWithoutExec = new Proxy(database, {
				get(target, property, receiver): unknown {
					if (property === '$client') return undefined;
					return Reflect.get(target, property, receiver);
				},
			});
			await wipeAndRestoreRequestStorage(databaseWithoutExec, captured.restoreSql);
			const afterFallbackSnapshot = await readRequestStorageSnapshot(database);
			expect(afterFallbackSnapshot).toStrictEqual(beforeSnapshot);
			expect(snapshotDigest(afterFallbackSnapshot)).toBe(snapshotDigest(beforeSnapshot));
			expect(sqlite.pragma('foreign_key_check')).toEqual([]);
		} finally {
			sqlite.close();
		}
	});

	it('clones SoftwareTotpAuthenticator state opaquely and isolates per-case mutations', async () => {
		const clock: SignInClock = { now: () => epochMillisecondsSchema.parse(1_893_456_000_000) };
		const source = createSoftwareTotpAuthenticator(clock);
		source.observeEnrollment('owner@example.invalid', {
			method: 'totp',
			totpURI:
				'otpauth://totp/Switchboard:owner@example.invalid?secret=JBSWY3DPFQQHO33SNRSCC&digits=6&period=30',
			backupCodes: ['backup-code-one', 'backup-code-two'],
		});

		const snapshot = source.snapshotEnrolledApps();
		expect(JSON.stringify(snapshot)).toBe('{"kind":"software-totp-snapshot"}');

		const clone = createSoftwareTotpAuthenticator(clock, snapshot);
		expect(await clone.currentCode('owner@example.invalid')).toBe(
			await source.currentCode('owner@example.invalid'),
		);
		expect(clone.recoveryCode('owner@example.invalid', 0)).toBe('backup-code-one');
		expect(clone.recoveryCodeCount('owner@example.invalid')).toBe(2);

		// Enrolling a new app in the clone must not affect the source or future clones from the snapshot.
		clone.observeEnrollment('extra@example.invalid', {
			method: 'totp',
			totpURI:
				'otpauth://totp/Switchboard:extra@example.invalid?secret=MZXW6YTBOI&digits=6&period=30',
			backupCodes: ['extra-code'],
		});
		expect(await clone.currentCode('extra@example.invalid')).toMatch(/^\d{6}$/u);
		await expect(source.currentCode('extra@example.invalid')).rejects.toThrow(/no enrolled app/u);
		const secondClone = createSoftwareTotpAuthenticator(clock, snapshot);
		await expect(secondClone.currentCode('extra@example.invalid')).rejects.toThrow(
			/no enrolled app/u,
		);

		// Forged snapshot objects are refused.
		expect(() =>
			createSoftwareTotpAuthenticator(clock, { kind: 'software-totp-snapshot' }),
		).toThrow(/Unknown software authenticator snapshot/u);
	});
});
