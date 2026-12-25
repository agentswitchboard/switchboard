import {
	createPersonProofKey,
	personCliDeviceCode,
	personProofKeyThumbprint,
	signTokenEndpointProof,
	trustedSignInClientAddressHeader,
	type SignInDatabase,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	readSignInJwksResponse,
} from '@agent-collaboration/sign-in-core/better-auth';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

import { redemptionBarrier } from '#sign-in-test-support/storage-cases/device-redemption-race';
import { nativeProofCookie } from '#sign-in-test-support/storage-cases/organization-provider-proof';
import {
	storageCaseOwnerEmail,
	type StorageCaseContext,
} from '#sign-in-test-support/storage-cases/storage-case-context';
import {
	createStorageMembership,
	createStoragePerson,
	resetStorageCase,
} from '#sign-in-test-support/storage-cases/storage-case-utilities';
import { storageProviderProperties } from '#sign-in-test-support/storage-cases/storage-provider-fixture';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';

const contenders = 3;
const tokenPair = z.object({
	token_type: z.literal('DPoP'),
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
});
const refused = z.strictObject({ error: z.literal('invalid_grant') });

// Each poll has its own wrapper. Hold the rows returned by Drizzle's real SELECT,
// leaving every UPDATE (including its predicate and RETURNING) entirely native.
function holdApprovedRead(
	database: SignInDatabase,
	deviceCode: string,
	arrive: () => Promise<void>,
): SignInDatabase {
	return new Proxy(database, {
		get(target, key, receiver: unknown): unknown {
			if (key !== 'select') return Reflect.get(target, key, receiver);
			return (fields?: Parameters<typeof target.select>[0]): unknown => {
				if (fields !== undefined) return target.select(fields);
				const selection = target.select();
				return new Proxy(selection, {
					get(builder, method, source: unknown): unknown {
						if (method !== 'from') return Reflect.get(builder, method, source);
						return (table: Parameters<typeof builder.from>[0]): unknown => {
							if (table !== personCliDeviceCode) return builder.from(table);
							const query = builder.from(personCliDeviceCode);
							const execute = query.execute.bind(query);
							query.execute = async (): ReturnType<typeof execute> => {
								const rows = await execute();
								if (
									rows.length !== 1 ||
									rows[0]?.deviceCode !== deviceCode ||
									rows[0].status !== 'approved'
								)
									throw new Error('Poll did not read the approved CLI device code');
								await arrive();
								return rows;
							};
							return query;
						};
					},
				});
			};
		},
	});
}

interface RaceObservation {
	readonly readArrivals: number;
	readonly statuses: readonly number[];
	readonly validPairs: number;
	readonly invalidGrants: number;
	readonly finalStatus: string | null;
}

export async function racePersonCliDeviceRedemption(
	context: StorageCaseContext,
): Promise<RaceObservation> {
	await resetStorageCase(context);
	// Align the storage clock with the controlled native provider clock on both hosts.
	context.setTime(initialSignInTestTime);
	const personId = await createStoragePerson(context, storageCaseOwnerEmail);
	const organizationId = await createStorageMembership(context, personId);
	const props = storageProviderProperties(context, organizationId);
	const {
		issuer,
		ownerFleetCliClientId: client_id,
		centralAdminAudience: resource,
	} = props.configuration;
	const cookie = await nativeProofCookie({
		context,
		personId,
		organizationId,
		confirmation: 'app',
	});
	const handler = createSignInHttpHandler(props);
	const browserHeaders = { cookie, origin: issuer, 'content-type': 'application/json' };
	const bootstrap = await handler(
		new Request(issuer + '/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: browserHeaders,
			body: '{}',
		}),
	);
	if (bootstrap.status !== 200)
		throw new Error('CLI bootstrap failed: ' + String(bootstrap.status));
	const start = await handler(
		new Request(issuer + '/api/auth/device/code', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				client_id,
				organization_id: organizationId,
				resource,
				scope: 'fleet:admin offline_access',
			}).toString(),
		}),
	);
	if (start.status !== 200) throw new Error('CLI device start failed: ' + String(start.status));
	const { device_code, user_code } = z
		.object({ device_code: z.string(), user_code: z.string() })
		.parse(await start.json());
	const approval = await handler(
		new Request(issuer + '/api/auth/cli-device/approve', {
			method: 'POST',
			headers: browserHeaders,
			body: JSON.stringify({ userCode: user_code }),
		}),
	);
	if (
		approval.status !== 200 ||
		!z.object({ kind: z.literal('approved') }).safeParse(await approval.json()).success
	)
		throw new Error('CLI approval failed: ' + String(approval.status));

	const { crypto, ids, clock } = context.platform;
	const key = await createPersonProofKey(crypto);
	const jkt = await personProofKeyThumbprint(crypto, key);
	const htu = issuer + '/api/auth/oauth2/token';
	const barrier = redemptionBarrier(contenders);
	const polls = Array.from({ length: contenders }, async (_, position): Promise<Response> => {
		let arrived = false;
		const pollHandler = createSignInHttpHandler({
			...props,
			openDatabase: () =>
				holdApprovedRead(context.openDatabase(), device_code, async () => {
					if (arrived) throw new Error('A poll reached the read barrier twice');
					arrived = true;
					await barrier.entered();
				}),
		});
		const dpop = await signTokenEndpointProof(crypto, {
			key,
			htu,
			requestId: ids.nextId(),
			issuedAtSeconds: Math.floor(clock.now() / 1000),
		});
		return pollHandler(
			new Request(htu, {
				method: 'POST',
				headers: {
					[trustedSignInClientAddressHeader]: '192.0.2.' + String(position + 1),
					'content-type': 'application/x-www-form-urlencoded',
					dpop,
				},
				body: new URLSearchParams({
					client_id,
					resource,
					device_code,
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
				}).toString(),
			}),
		);
	});
	try {
		const premature = Promise.race(polls).then((response) => {
			throw new Error('Poll returned before all approved reads: ' + String(response.status));
		});
		await Promise.race([barrier.reached, premature]);
		barrier.releaseAll();
		const responses = await Promise.all(polls);
		const keys = createLocalJWKSet(
			z
				.object({ keys: z.array(z.looseObject({ kty: z.string(), kid: z.string() })) })
				.parse(await (await readSignInJwksResponse(props)).json()),
		);
		const outcomes = await Promise.all(
			responses.map(async (response) => {
				const body: unknown = await response.json();
				if (response.status === 400 && refused.safeParse(body).success) return 'invalid_grant';
				const pair = tokenPair.safeParse(body);
				if (response.status !== 200 || !pair.success) return 'unexpected';
				const verified = await jwtVerify(pair.data.access_token, keys, {
					issuer,
					audience: resource,
					typ: 'at+jwt',
					algorithms: ['EdDSA'],
					currentDate: new Date(clock.now()),
				});
				return z
					.object({
						token_profile: z.literal('person-fleet'),
						cnf: z.object({ jkt: z.literal(jkt) }),
						sub: z.literal(personId),
						organization_id: z.literal(organizationId),
						client_id: z.literal(client_id),
					})
					.safeParse(verified.payload).success
					? 'valid'
					: 'unexpected';
			}),
		);
		const [row] = await context
			.openDatabase()
			.select({ status: personCliDeviceCode.status })
			.from(personCliDeviceCode)
			.where(eq(personCliDeviceCode.deviceCode, device_code));
		return {
			readArrivals: barrier.count(),
			statuses: responses
				.map((response) => response.status)
				.toSorted((left, right) => left - right),
			validPairs: outcomes.filter((value) => value === 'valid').length,
			invalidGrants: outcomes.filter((value) => value === 'invalid_grant').length,
			finalStatus: row?.status ?? null,
		};
	} finally {
		barrier.releaseAll();
		await Promise.allSettled(polls);
	}
}
