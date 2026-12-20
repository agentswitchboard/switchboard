import { signInSigningKeys, uuid7Schema } from '@agent-collaboration/sign-in-core';
import { sql } from 'drizzle-orm';
import { createLocalJWKSet, jwtVerify } from 'jose';
import type { WorkerOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { initializeWorkerKeys } from '#sign-in-test-support/test-fixtures/signing-key-fixture';

const keysPath = '/api/auth/jwks';
const discoveryPath = '/.well-known/oauth-authorization-server';
const keysCallerName = 'sign-in-keys-caller';
const keysCaller = {
	config: {
		name: keysCallerName,
		compatibilityDate: '2026-08-15',
		manifest: {
			mainModule: 'keys-caller.mjs',
			modules: {
				'keys-caller.mjs': {
					type: 'esm',
					contents:
						'export default { fetch(request, env) { return env.SIGN_IN_KEYS.fetch(request); } };',
				},
			},
		},
		env: {
			SIGN_IN_KEYS: { type: 'worker', worker: 'sign-in', exportName: 'SignInJwks' },
		},
	},
} satisfies WorkerOptions;

const publicKeysSchema = z.object({
	key_set_order: z.strictObject({ generation: z.int(), restore_epoch: z.int() }),
	keys: z
		.array(
			z.object({
				kty: z.literal('AKP'),
				use: z.literal('sig'),
				alg: z.literal('ML-DSA-65'),
				pub: z.string().length(2603),
				kid: z.uuidv7(),
			}),
		)
		.min(1),
});

useControlledSignInClock();

it('reads populated signing keys without attempting an OAuth client insert when Machine Login is configured', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({
		host: 'cloudflare',
		turnstileSecret: 'published-test',
		signInKeysCaller: keysCaller,
		machineLogin: {
			routerClientId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a1'),
			machineAudience: 'https://central.example.invalid/machine',
		},
	});
	try {
		const publicResponse = await harness.auth(keysPath);
		expect(publicResponse.status).toBe(200);
		const publicKeys: unknown = await publicResponse.json();
		publicKeysSchema.parse(publicKeys);
		await harness.database.run(sql`CREATE TABLE proof_oauth_client_inserts (attempt INTEGER)`);
		// BEFORE INSERT records even an insert that takes ON CONFLICT DO NOTHING.
		await harness.database.run(sql`CREATE TRIGGER proof_record_oauth_client_insert
			BEFORE INSERT ON oauthClient BEGIN INSERT INTO proof_oauth_client_inserts VALUES (1); END`);

		const caller = await harness.miniflare.getWorker(keysCallerName);
		const privateResponse = await caller.fetch(new URL(keysPath, harness.issuer));

		expect(privateResponse.status).toBe(200);
		expect(await privateResponse.json()).toEqual(publicKeys);
		expect(await harness.database.all(sql`SELECT attempt FROM proof_oauth_client_inserts`)).toEqual(
			[],
		);
	} finally {
		await harness.close();
	}
});

it('serves only the issuer public keys through the named sign-in service binding', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({
		host: 'cloudflare',
		turnstileSecret: 'published-test',
		signInKeysCaller: keysCaller,
		uninitializedSigningKeys: true,
	});
	try {
		const uninitialized = await harness.auth(keysPath);
		expect(uninitialized.status).toBe(503);
		expect(uninitialized.headers.get('cache-control')).toBe('no-store');
		const binding = await harness.miniflare.getWorker(keysCallerName);
		const unavailable = await binding.fetch(new URL(keysPath, harness.issuer));
		expect(unavailable.status).toBe(503);
		expect(unavailable.headers.get('cache-control')).toBe('no-store');
		expect(
			await harness.database.select({ id: signInSigningKeys.kid }).from(signInSigningKeys),
		).toEqual([]);
		const caller = await harness.miniflare.getWorker(keysCallerName);
		await initializeWorkerKeys(harness.miniflare);
		const privateKeysResponse = await caller.fetch(new URL(keysPath, harness.issuer));
		expect(privateKeysResponse.status).toBe(200);
		const privateKeys: unknown = await privateKeysResponse.json();
		const parsedPrivateKeys = publicKeysSchema.parse(privateKeys);
		expect(
			await harness.database.select({ id: signInSigningKeys.kid }).from(signInSigningKeys),
		).toEqual(parsedPrivateKeys.keys.map(({ kid }) => ({ id: kid })));

		await harness.ownerToken();
		const [provisioningSend] = harness.centralProvisioning.sends;
		if (provisioningSend === undefined) throw new Error('Sign-in sent no organization stamp');
		const publicKeysResponse = await harness.auth(keysPath);
		expect(publicKeysResponse.status).toBe(200);
		expect(privateKeys).toEqual(await publicKeysResponse.json());
		expect(privateKeysResponse.headers.get('cache-control')).toBe(
			publicKeysResponse.headers.get('cache-control'),
		);
		const verified = await jwtVerify(
			provisioningSend.organizationStatement,
			createLocalJWKSet(parsedPrivateKeys),
			{
				issuer: harness.issuer,
				audience: 'https://central.example.invalid/identity',
				typ: 'fleet-organization-stamp+jwt',
				algorithms: ['ML-DSA-65'],
				currentDate: new Date(controlledSignInClock.now()),
			},
		);
		expect(verified.payload.sub).toBe(provisioningSend.organizationId);

		expect((await harness.auth(discoveryPath)).status, 'public discovery').toBe(200);
		for (const pathname of [discoveryPath, '/api/auth/get-session']) {
			const refused = await caller.fetch(new URL(pathname, harness.issuer));
			expect(refused.status, `private GET ${pathname}`).toBe(404);
		}
		for (const method of ['POST', 'HEAD']) {
			const refused = await caller.fetch(new URL(keysPath, harness.issuer), { method });
			expect(refused.status, `private ${method} ${keysPath}`).toBe(405);
			expect(refused.headers.get('allow')).toBe('GET');
		}
	} finally {
		await harness.close();
	}
});
