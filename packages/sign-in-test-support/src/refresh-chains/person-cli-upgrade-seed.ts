import { createHash } from 'node:crypto';

import {
	createPersonProofKey,
	exportPersonProofPrivateJwk,
	oauthAccessToken,
	oauthClient,
	oauthClientResource,
	oauthRefreshToken,
	oauthResource,
	organizationIdSchema,
	personIdSchema,
	personProofKeyThumbprint,
	session,
	type OrganizationId,
	type PersonId,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	createSignInProvider,
	fleetPermissionsForRole,
} from '@agent-collaboration/sign-in-core/better-auth';
import { betterAuth } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { symmetricEncrypt } from 'better-auth/crypto';
import { signJWT } from 'better-auth/plugins/jwt';
import { eq } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';

import { nativeProofCookie } from '#sign-in-test-support/storage-cases/organization-provider-proof';
import {
	storageCaseOwnerEmail,
	type StorageCaseContext,
} from '#sign-in-test-support/storage-cases/storage-case-context';
import {
	createStorageMembership,
	createStoragePerson,
} from '#sign-in-test-support/storage-cases/storage-case-utilities';
import { storageProviderProperties } from '#sign-in-test-support/storage-cases/storage-provider-fixture';
import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';

const minuteMs = 60 * 1000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** When the store is upgraded. Every row below was written before it. */
export const cliUpgradeAtMs = initialSignInTestTime;
export const upgradedMachineAudience = 'https://central.example.invalid/machine';
const refreshTokenExpiresAtMs = cliUpgradeAtMs + 23 * dayMs;

// The two tables 0009 widens, as the last release left them.
export const refreshTokenAt0008 = sqliteTable('oauthRefreshToken', {
	id: text('id').primaryKey(),
	token: text('token').notNull(),
	clientId: text('clientId').notNull(),
	sessionId: text('sessionId'),
	userId: text('userId').notNull(),
	referenceId: text('referenceId'),
	authorizationCodeId: text('authorizationCodeId'),
	resources: text('resources'),
	expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
	createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
	revoked: integer('revoked', { mode: 'timestamp_ms' }),
	rotatedAt: integer('rotatedAt', { mode: 'timestamp_ms' }),
	rotationReplayResponse: text('rotationReplayResponse'),
	rotationReplayExpiresAt: integer('rotationReplayExpiresAt', { mode: 'timestamp_ms' }),
	confirmation: text('confirmation'),
	scopes: text('scopes').notNull(),
});
const personCliDeviceCodeAt0008 = sqliteTable('personCliDeviceCode', {
	id: text('id').primaryKey(),
	deviceCode: text('deviceCode').notNull(),
	userCode: text('userCode').notNull(),
	clientId: text('clientId').notNull(),
	organizationId: text('organizationId').notNull(),
	resource: text('resource').notNull(),
	scope: text('scope').notNull(),
	status: text('status').notNull(),
	userId: text('userId'),
	approverSessionId: text('approverSessionId'),
	expiresAt: integer('expiresAt', { mode: 'timestamp_ms' }).notNull(),
	pollingInterval: integer('pollingInterval').notNull(),
	createdAt: integer('createdAt', { mode: 'timestamp_ms' }).notNull(),
	updatedAt: integer('updatedAt', { mode: 'timestamp_ms' }).notNull(),
});

const seededCliSchema = z.strictObject({
	personId: personIdSchema,
	organizationId: organizationIdSchema,
	sessionId: z.uuidv7(),
	refreshRowId: z.uuidv7(),
	refreshToken: z.string(),
	/** Issued by the last release: its `sid` is the browser session. */
	accessToken: z.string(),
	key: z.strictObject({
		kty: z.literal('EC'),
		crv: z.literal('P-256'),
		x: z.string(),
		y: z.string(),
		d: z.string(),
	}),
});
export type SeededCli = z.infer<typeof seededCliSchema>;

export const cliUpgradeSeedSchema = z.strictObject({
	soleOrganization: seededCliSchema.extend({ cookie: z.string() }),
	/** One browser session approved both of these Macs for the first organization. */
	twoMacs: z.strictObject({
		cookie: z.string(),
		otherOrganizationId: organizationIdSchema,
		first: seededCliSchema,
		second: seededCliSchema,
	}),
	loopbackSeveralOrganizations: seededCliSchema,
	/** Its browser session approved device codes for two organizations. */
	conflictingDeviceOrganizations: seededCliSchema,
	signedOut: seededCliSchema,
	expiredSession: seededCliSchema,
	explicitlyRevoked: seededCliSchema,
	machine: z.strictObject({
		enrollmentId: z.uuidv7(),
		organizationId: organizationIdSchema,
		usedRefreshToken: z.string(),
		successorRefreshToken: z.string(),
	}),
	refreshRowIds: z.array(z.uuidv7()),
	accessRowIds: z.array(z.uuidv7()),
});
export type CliUpgradeSeed = z.infer<typeof cliUpgradeSeedSchema>;

export const refreshTokenDigest = (token: string): string =>
	createHash('sha256').update(token).digest('base64url');

type StorageProviderProps = ReturnType<typeof storageProviderProperties>;

/** Signs what the last release signed. The issuer's own stored key signs it. */
async function signReleasedAccessToken(
	provider: StorageProviderProps,
	payload: Readonly<Record<string, unknown>>,
): Promise<string> {
	const base = createSignInProvider({ ...provider, authority: { kind: 'public' } });
	const response = await betterAuth({
		...base.options,
		plugins: [
			...base.options.plugins,
			{
				id: 'released-access-token-proof',
				endpoints: {
					signReleased: createAuthEndpoint(
						'/__storage-proof/released-access-token',
						{ method: 'POST', body: z.record(z.string(), z.unknown()) },
						async (context) =>
							context.json({
								token: await signJWT(context, {
									options: {
										jwt: { issuer: provider.configuration.issuer },
										jwks: { keyPairConfig: { alg: 'EdDSA' } },
									},
									header: { typ: 'at+jwt' },
									payload: context.body,
								}),
							}),
					),
				},
			},
		],
	}).handler(
		new Request(provider.configuration.issuer + '/api/auth/__storage-proof/released-access-token', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: provider.configuration.issuer },
			body: JSON.stringify(payload),
		}),
	);
	if (!response.ok) throw new Error(`Released token signing failed: ${response.status}`);
	return z.object({ token: z.string() }).parse(await response.json()).token;
}

interface SeedWriter {
	readonly context: StorageCaseContext;
	readonly provider: StorageProviderProps;
	readonly insertSession: (props: {
		readonly personId: PersonId;
		readonly organizationId: OrganizationId;
		readonly expiresAtMs: number;
	}) => Promise<string>;
	readonly insertRedeemedDevice: (props: {
		readonly personId: PersonId;
		readonly organizationId: OrganizationId;
		readonly sessionId: string;
	}) => Promise<void>;
	/** A Mac that has refreshed once: its first token is used, its second is current. */
	readonly insertCli: (props: {
		readonly personId: PersonId;
		readonly organizationId: OrganizationId;
		readonly sessionId: string;
		readonly method: 'loopback' | 'device-code';
	}) => Promise<SeededCli>;
}

function createSeedWriter(context: StorageCaseContext, provider: StorageProviderProps): SeedWriter {
	const { ids, clock, crypto } = context.platform;
	const { ownerFleetCliClientId: clientId, centralAdminAudience, issuer } = provider.configuration;
	const scopes = ['fleet:admin', 'offline_access'];
	return {
		context,
		provider,
		async insertSession({ personId, organizationId, expiresAtMs }) {
			const id = ids.nextId();
			const createdAt = new Date(clock.now() - dayMs);
			await context
				.openDatabase()
				.insert(session)
				.values({
					id,
					token: `seeded-session-${id}`,
					userId: personId,
					activeOrganizationId: organizationId,
					expiresAt: new Date(expiresAtMs),
					createdAt,
					updatedAt: createdAt,
				});
			return id;
		},
		async insertRedeemedDevice({ personId, organizationId, sessionId }) {
			const id = ids.nextId();
			const createdAt = new Date(clock.now() - dayMs);
			await context
				.openDatabase()
				.insert(personCliDeviceCodeAt0008)
				.values({
					id,
					deviceCode: `seeded-device-${id}`,
					userCode: `SEEDED-${id}`,
					clientId,
					organizationId,
					resource: centralAdminAudience,
					scope: scopes.join(' '),
					status: 'redeemed',
					userId: personId,
					approverSessionId: sessionId,
					expiresAt: new Date(createdAt.getTime() + 10 * minuteMs),
					pollingInterval: 5000,
					createdAt,
					updatedAt: createdAt,
				});
		},
		async insertCli({ personId, organizationId, sessionId, method }) {
			const key = await createPersonProofKey(crypto, { extractable: true });
			const jkt = await personProofKeyThumbprint(crypto, key);
			const refreshRowId = ids.nextId();
			const refreshToken = `seeded-refresh-${refreshRowId}`;
			const usedRowId = ids.nextId();
			const rotatedAt = new Date(clock.now() - hourMs);
			const row = {
				clientId,
				sessionId,
				userId: personId,
				authorizationCodeId: method === 'loopback' ? ids.nextId() : null,
				resources: JSON.stringify([centralAdminAudience]),
				expiresAt: new Date(refreshTokenExpiresAtMs),
				confirmation: JSON.stringify({ jkt }),
				scopes: JSON.stringify(scopes),
			};
			const database = context.openDatabase();
			await database.insert(refreshTokenAt0008).values({
				...row,
				id: usedRowId,
				token: refreshTokenDigest(`seeded-refresh-${usedRowId}`),
				createdAt: new Date(clock.now() - dayMs),
				revoked: rotatedAt,
				rotatedAt,
			});
			await database.insert(refreshTokenAt0008).values({
				...row,
				id: refreshRowId,
				token: refreshTokenDigest(refreshToken),
				createdAt: rotatedAt,
			});
			await database.insert(oauthAccessToken).values({
				id: ids.nextId(),
				token: refreshTokenDigest(`seeded-opaque-${refreshRowId}`),
				clientId,
				sessionId,
				userId: personId,
				refreshId: refreshRowId,
				resources: row.resources,
				expiresAt: new Date(clock.now() + 5 * minuteMs),
				createdAt: rotatedAt,
				confirmation: row.confirmation,
				scopes: row.scopes,
			});
			const snapshot = await context.store.authorizations.readPersonFleetSnapshot(
				personId,
				sessionId,
				organizationId,
			);
			if (snapshot.kind !== 'available' || snapshot.value === null)
				throw new Error('The seeded person has no authority to sign into a token');
			const { subject, organizationFence, sessionExpiresAt } = snapshot.value;
			const issuedAt = Math.floor(clock.now() / 1000);
			const accessToken = await signReleasedAccessToken(provider, {
				token_profile: 'person-fleet',
				organization_id: organizationId,
				authorization_subject_id: subject?.id,
				person_revision: subject?.revision,
				organization_revision: organizationFence?.revision,
				permission_policy_digest: organizationFence?.permissionPolicyDigest,
				permissions: fleetPermissionsForRole('owner')?.toSorted(),
				session_expires_at_ms: sessionExpiresAt,
				authorization_snapshot_at_ms: issuedAt * 1000,
				authorization_snapshot_valid_until_ms: (issuedAt + 300) * 1000,
				iss: issuer,
				aud: centralAdminAudience,
				sub: personId,
				sid: sessionId,
				client_id: clientId,
				azp: clientId,
				scope: scopes.join(' '),
				iat: issuedAt,
				exp: issuedAt + 300,
				jti: ids.nextId(),
				cnf: { jkt },
			});
			return {
				personId,
				organizationId,
				sessionId,
				refreshRowId,
				refreshToken,
				accessToken,
				key: await exportPersonProofPrivateJwk(crypto, key),
			};
		},
	};
}

async function insertMachine(
	{ context, provider }: SeedWriter,
	organizationId: OrganizationId,
	userId: PersonId,
): Promise<CliUpgradeSeed['machine']> {
	const { ids, clock } = context.platform;
	const database = context.openDatabase();
	const enrollmentId = ids.nextId();
	const createdAt = new Date(clock.now() - dayMs);
	await database.insert(oauthClient).values({
		id: ids.nextId(),
		clientId: enrollmentId,
		tokenEndpointAuthMethod: 'none',
		grantTypes: '["refresh_token"]',
		scopes: '["offline_access"]',
		redirectUris: '[]',
		skipConsent: true,
		disabled: false,
		metadata: JSON.stringify({ kind: 'machineEnrollment', organizationId, enrollmentId }),
		createdAt,
		updatedAt: createdAt,
	});
	await database
		.insert(oauthResource)
		.values({ id: ids.nextId(), identifier: upgradedMachineAudience, name: 'Machine link' });
	await database
		.insert(oauthClientResource)
		.values({ id: ids.nextId(), clientId: enrollmentId, resourceId: upgradedMachineAudience });
	const [usedId, successorId] = [ids.nextId(), ids.nextId()];
	const [usedRefreshToken, successorRefreshToken] = [
		`seeded-machine-${usedId}`,
		`seeded-machine-${successorId}`,
	];
	const row = {
		clientId: enrollmentId,
		userId,
		referenceId: `${organizationId}:${enrollmentId}`,
		resources: JSON.stringify([upgradedMachineAudience]),
		expiresAt: new Date(refreshTokenExpiresAtMs),
		scopes: '["offline_access"]',
	};
	const rotatedAt = new Date(clock.now() - minuteMs);
	await database.insert(refreshTokenAt0008).values({
		...row,
		id: successorId,
		token: refreshTokenDigest(successorRefreshToken),
		createdAt: rotatedAt,
	});
	await database.insert(refreshTokenAt0008).values({
		...row,
		id: usedId,
		token: refreshTokenDigest(usedRefreshToken),
		createdAt,
		revoked: rotatedAt,
		rotatedAt,
		// The last release's envelope and its five minute limit.
		rotationReplayResponse: await symmetricEncrypt({
			key: provider.secret,
			data: JSON.stringify({
				successorId,
				refreshToken: successorRefreshToken,
				organizationId,
				enrollmentId,
			}),
		}),
		rotationReplayExpiresAt: new Date(rotatedAt.getTime() + 5 * minuteMs),
	});
	return { enrollmentId, organizationId, usedRefreshToken, successorRefreshToken };
}

/** Fills a 0008 store with one of each login the last release could have left behind. */
export async function seedCliLoginsAt0008(context: StorageCaseContext): Promise<CliUpgradeSeed> {
	context.setTime(cliUpgradeAtMs);
	const { ids } = context.platform;
	const database = context.openDatabase();
	const ownerId = await createStoragePerson(context, storageCaseOwnerEmail);
	const ownerOrganizationId = await createStorageMembership(context, ownerId);
	const provider = storageProviderProperties(context, ownerOrganizationId);
	const writer = createSeedWriter(context, provider);
	const browserSessionEndsAtMs = cliUpgradeAtMs + hourMs;

	async function signInBrowser(
		personId: PersonId,
		organizationId: OrganizationId,
	): Promise<{ readonly cookie: string; readonly sessionId: string }> {
		const cookie = await nativeProofCookie({
			context,
			personId,
			organizationId,
			confirmation: 'app',
		});
		const [opened, ...others] = await database
			.update(session)
			.set({ activeOrganizationId: organizationId, expiresAt: new Date(browserSessionEndsAtMs) })
			.where(eq(session.userId, personId))
			.returning({ id: session.id });
		if (opened === undefined || others.length > 0)
			throw new Error('The seeded person should have one browser session');
		return { cookie, sessionId: opened.id };
	}
	async function soleOrganizationCli(expiresAtMs = browserSessionEndsAtMs): Promise<SeededCli> {
		const personId = await createStoragePerson(context, `${ids.nextId()}@example.invalid`);
		const organizationId = await createStorageMembership(context, personId);
		const sessionId = await writer.insertSession({ personId, organizationId, expiresAtMs });
		return writer.insertCli({ personId, organizationId, sessionId, method: 'loopback' });
	}

	const owner = await signInBrowser(ownerId, ownerOrganizationId);
	// The deployment's own CLI client and resources, as its owner created them.
	const bootstrap = await createSignInHttpHandler(provider)(
		new Request(provider.configuration.issuer + '/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: {
				cookie: owner.cookie,
				origin: provider.configuration.issuer,
				'content-type': 'application/json',
			},
			body: '{}',
		}),
	);
	if (bootstrap.status !== 200) throw new Error(`Seed bootstrap failed: ${bootstrap.status}`);

	const soleOrganization = {
		cookie: owner.cookie,
		...(await writer.insertCli({
			personId: ownerId,
			organizationId: ownerOrganizationId,
			sessionId: owner.sessionId,
			method: 'loopback',
		})),
	};

	const severalId = await createStoragePerson(context, `${ids.nextId()}@example.invalid`);
	const firstOrganizationId = await createStorageMembership(context, severalId);
	const otherOrganizationId = await createStorageMembership(context, severalId);
	const approver = await signInBrowser(severalId, firstOrganizationId);
	const approvedMac = async (): Promise<SeededCli> => {
		const approval = {
			personId: severalId,
			organizationId: firstOrganizationId,
			sessionId: approver.sessionId,
		};
		await writer.insertRedeemedDevice(approval);
		return writer.insertCli({ ...approval, method: 'device-code' });
	};
	const twoMacs = {
		cookie: approver.cookie,
		otherOrganizationId,
		first: await approvedMac(),
		second: await approvedMac(),
	};

	const inFirstOrganization = {
		personId: severalId,
		organizationId: firstOrganizationId,
		expiresAtMs: browserSessionEndsAtMs,
	};
	const loopbackSession = {
		...inFirstOrganization,
		sessionId: await writer.insertSession(inFirstOrganization),
	};
	const loopbackSeveralOrganizations = await writer.insertCli({
		...loopbackSession,
		method: 'loopback',
	});
	const conflictingSession = {
		...inFirstOrganization,
		sessionId: await writer.insertSession(inFirstOrganization),
	};
	await writer.insertRedeemedDevice(conflictingSession);
	await writer.insertRedeemedDevice({ ...conflictingSession, organizationId: otherOrganizationId });
	const conflictingDeviceOrganizations = await writer.insertCli({
		...conflictingSession,
		method: 'device-code',
	});

	const signedOut = await soleOrganizationCli();
	await database.delete(session).where(eq(session.id, signedOut.sessionId));
	const expiredSession = await soleOrganizationCli(cliUpgradeAtMs - minuteMs);
	const explicitlyRevoked = await soleOrganizationCli();
	const machine = await insertMachine(writer, ownerOrganizationId, ownerId);
	return {
		soleOrganization,
		twoMacs,
		loopbackSeveralOrganizations,
		conflictingDeviceOrganizations,
		signedOut,
		expiredSession,
		explicitlyRevoked,
		machine,
		refreshRowIds: (
			await database.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken)
		).map((row) => row.id),
		accessRowIds: (await database.select({ id: oauthAccessToken.id }).from(oauthAccessToken)).map(
			(row) => row.id,
		),
	};
}
