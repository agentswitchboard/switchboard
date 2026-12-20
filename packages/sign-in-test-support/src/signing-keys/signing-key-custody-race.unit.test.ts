import { fileURLToPath } from 'node:url';

import {
	createSignInSigningKeyCustody,
	sealSignInSigningSeed,
	signInSchema,
	type AtomicRunner,
} from '@agent-collaboration/sign-in-core';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { z } from 'zod';

import {
	dbIdentity,
	fixtureId,
	kekDocument,
	kid,
	pqCrypto,
	wrap,
} from '#sign-in-test-support/signing-keys/signing-fixtures';
import { platform } from '#sign-in-test-support/signing-keys/unit-custody';

it('reports committed activation when revocation removes the active key after the snapshot', async () => {
	const sqlite = new Database(':memory:');
	try {
		const database = drizzle(sqlite, { schema: signInSchema });
		migrate(database, {
			migrationsFolder: fileURLToPath(new URL('../../../sign-in-core/drizzle', import.meta.url)),
		});
		const runAtomically: AtomicRunner = async (statements) => {
			const execute = sqlite.transaction(() =>
				statements.map((statement) => z.array(z.unknown()).parse(statement.all())),
			);
			return { kind: 'committed', rows: execute.immediate() };
		};
		const options = {
			openDatabase: () => database,
			platform: { ...createWebSignInCapabilities(platform.clock), runAtomically },
			expectedDbIdentity: dbIdentity,
			kekDocument,
			pqCrypto,
		};
		const custody = createSignInSigningKeyCustody(options);
		const stagedKid = fixtureId(4);
		const initial = await wrap(new Uint8Array(32).fill(2));
		const staged = await sealSignInSigningSeed({
			kid: stagedKid,
			dbIdentity,
			pqCrypto,
			kekDocument,
		});
		expect((await custody.genesis({ opId: fixtureId(5), sealedSeed: initial })).kind).toBe(
			'committed',
		);
		expect(
			(await custody.stage({ opId: fixtureId(6), expectedGen: 1, sealedSeed: staged })).kind,
		).toBe('committed');

		// The activation batch is prepared against generation 2, then runs at generation 3.
		let activationCounts: number[] = [];
		const afterSnapshot: AtomicRunner = async (statements) => {
			const revoked = await custody.revoke({ opId: fixtureId(7), expectedGen: 2, kid });
			if (revoked.kind !== 'committed') throw new Error('Concurrent revocation failed');
			const result = await runAtomically(statements);
			if (result.kind === 'committed') activationCounts = result.rows.map((rows) => rows.length);
			return result;
		};
		const writer = createSignInSigningKeyCustody({
			...options,
			platform: { ...options.platform, runAtomically: afterSnapshot },
		});
		const activation = await writer.activate({ opId: fixtureId(8), expectedGen: 3, stagedKid });

		expect(activationCounts).toEqual([1, 0, 1, 1]);
		const snapshot = await custody.readFreshCustodySnapshot();
		expect(snapshot.state?.keySetGeneration).toBe(4);
		expect(snapshot.keys.find((row) => row.kid === kid)?.slot).toBe('revoked');
		expect(snapshot.keys.find((row) => row.kid === stagedKid)?.slot).toBe('active');
		expect(activation).toEqual({ kind: 'committed', result: { kid: stagedKid } });
	} finally {
		sqlite.close();
	}
});
