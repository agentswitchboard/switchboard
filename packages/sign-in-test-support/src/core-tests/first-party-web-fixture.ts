import { fileURLToPath } from 'node:url';

import { makeSignature } from 'better-auth/crypto';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { z } from 'zod';

import {
	createStorageCaseContext,
	storageCaseTime,
	storageCaseOwnerEmail,
} from '#sign-in-test-support/storage-cases/storage-case-context';
import {
	fixtureSigning,
	initializeFixtureSigning,
} from '#sign-in-test-support/storage-cases/storage-signing';

import { createSignInProvider } from '../../../sign-in-core/src/better-auth/provider-configuration';
import { createProviderRequestState } from '../../../sign-in-core/src/better-auth/provider-request-state';
import {
	createSignInHttpHandler,
	type SignInHttpConfiguration,
} from '../../../sign-in-core/src/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '../../../sign-in-core/src/contracts/deployment-configuration';
import {
	member,
	organization,
	session,
	signInSchema,
	user,
} from '../../../sign-in-core/src/storage/sign-in-schema';
import { createSignInStore } from '../../../sign-in-core/src/storage/sign-in-store';

export async function createFirstPartyWebFixture(
	options: { uninitializedSigningKeys?: boolean } = {},
): Promise<{
	readonly configuration: SignInHttpConfiguration;
	readonly database: ReturnType<typeof drizzle<typeof signInSchema>>;
	readonly provider: ReturnType<typeof createSignInProvider>;
	readonly cookie: string;
	readonly sid: string;
	readonly sub: string;
	readonly clientSecret: string;
	readonly request: (path: string, init?: RequestInit) => Promise<Response>;
	readonly close: () => void;
}> {
	const connection = new Database(':memory:');
	const database = drizzle(connection, { schema: signInSchema });
	migrate(database, {
		migrationsFolder: fileURLToPath(new URL('../../../sign-in-core/drizzle/', import.meta.url)),
	});
	const context = createStorageCaseContext({
		openDatabase: () => database,
		runAtomically: async (statements) => {
			try {
				return {
					kind: 'committed',
					rows: connection
						.transaction(() =>
							statements.map((statement) => z.array(z.unknown()).parse(statement.all())),
						)
						.immediate(),
				};
			} catch {
				return { kind: 'failed', reason: 'database-error' };
			}
		},
	});
	const sub = context.platform.ids.nextId();
	const sid = context.platform.ids.nextId();
	const organizationId = context.platform.ids.nextId();
	const clientSecret = 'synthetic-first-party-client-secret-'.repeat(2);
	const base = {
		openDatabase: context.openDatabase,
		store: createSignInStore({
			openDatabase: context.openDatabase,
			platform: context.platform,
			ownerEmail: storageCaseOwnerEmail,
		}),
		platform: context.platform,
		configuration: signInConfigurationSchema.parse({
			issuer: 'http://127.0.0.1:9901',
			mode: 'private',
			ownerEmail: storageCaseOwnerEmail,
			toolPortalOrigin: 'https://portal.example.invalid',
			managementAudience: 'https://portal.example.invalid/management',
			centralIdentityAudience: 'https://central.example.invalid/identity',
			centralAdminAudience: 'https://central.example.invalid/admin',
			centralWebLinkAudience: 'central-ws-web',
			centralCliLinkAudience: 'central-ws-cli',
			centralWebSocketOrigin: 'wss://central.example.invalid',
			centralPublicOrigin: 'https://central.example.invalid',
			adminPageClientId: 'admin-page-local',
			ownerFleetCliClientId: 'fleet-cli-local',
			ownerCliClientId: 'owner-cli-local',
			ownerCliRedirectUri: 'http://127.0.0.1/callback',
			organizationStatementLifetimeSeconds: 10_368_000,
			organizationIds: [organizationId],
			turnstile: { kind: 'disabled-for-staging' },
			firstPartyWebClients: [
				{
					clientId: 'app-web',
					origin: 'https://app.example.invalid',
					callbackPath: '/auth/callback',
					postLogoutRedirectPath: '/signed-out',
					audience: 'https://app.example.invalid',
					tokenEndpointAuthMethod: 'client_secret_basic',
					allowedAcrValues: ['urn:switchboard:2fa:any', 'urn:switchboard:2fa:passkey'],
				},
			],
		}),
		secret: 'synthetic-auth-secret-'.repeat(3),
		turnstileSecret: {
			kind: 'missing',
		} satisfies import('@agent-collaboration/sign-in-core/better-auth').SignInProviderProps['turnstileSecret'],
		google: { clientId: 'fixture', clientSecret: 'fixture-secret' },
		github: { clientId: 'fixture', clientSecret: 'fixture-secret' },
		firstPartyWebClientSecrets: { 'app-web': clientSecret },
		endSessionSigningKey: 'synthetic-end-session-signing-key-'.repeat(2),
	};
	const configuration: SignInHttpConfiguration = { ...base, ...fixtureSigning(base) };
	if (!options.uninitializedSigningKeys) await initializeFixtureSigning(configuration);
	await database.insert(user).values({
		id: sub,
		name: 'Fixture owner',
		email: storageCaseOwnerEmail,
		emailVerified: true,
		twoFactorEnabled: true,
		secondFactorSetAt: storageCaseTime,
		createdAt: new Date(storageCaseTime),
		updatedAt: new Date(storageCaseTime),
	});
	await database.insert(organization).values({
		id: organizationId,
		name: 'Fixture organization',
		slug: 'fixture',
		fleetState: 'ready',
		createdAt: new Date(storageCaseTime),
	});
	await database.insert(member).values({
		id: context.platform.ids.nextId(),
		organizationId,
		userId: sub,
		role: 'owner',
		createdAt: new Date(storageCaseTime),
	});
	await database.insert(session).values({
		id: sid,
		userId: sub,
		token: 'opaque-fixture-session-token',
		activeOrganizationId: organizationId,
		createdAt: new Date(storageCaseTime - 86_400_000),
		updatedAt: new Date(storageCaseTime),
		expiresAt: new Date(storageCaseTime + 86_400_000),
		secondFactorAt: storageCaseTime,
		secondFactorMethod: 'passkey',
	});
	const provider = createSignInProvider({
		...configuration,
		requestState: createProviderRequestState(),
		authority: { kind: 'public' },
	});
	const nativeContext = await provider.$context;
	const cookie = `${nativeContext.authCookies.sessionToken.name}=${encodeURIComponent(`opaque-fixture-session-token.${await makeSignature('opaque-fixture-session-token', configuration.secret)}`)}`;
	const handler = createSignInHttpHandler(configuration);
	return {
		configuration,
		database,
		provider,
		cookie,
		sub,
		sid,
		clientSecret,
		request: (path, init = {}) =>
			handler(
				new Request(new URL(path, configuration.configuration.issuer), {
					...init,
					headers: new Headers({
						cookie,
						origin: configuration.configuration.issuer,
						'sec-fetch-site': 'same-origin',
						...Object.fromEntries(new Headers(init.headers)),
					}),
				}),
			),
		close: () => connection.close(),
	};
}
