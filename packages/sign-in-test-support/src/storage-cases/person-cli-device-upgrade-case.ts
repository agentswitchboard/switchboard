import { oauthClient } from '@agent-collaboration/sign-in-core';
import { createSignInHttpHandler } from '@agent-collaboration/sign-in-core/better-auth';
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

type ClientRow = typeof oauthClient.$inferSelect;

export async function readDeviceLoginClients(context: StorageCaseContext): Promise<ClientRow[]> {
	return context.openDatabase().select().from(oauthClient).orderBy(oauthClient.clientId);
}

export async function seedClientsBeforeDeviceLogin(
	context: StorageCaseContext,
): Promise<ClientRow[]> {
	const { ids, clock } = context.platform;
	const { configuration } = storageProviderProperties(context, ids.nextId());
	const createdAt = new Date(clock.now());
	const native = {
		createdAt,
		updatedAt: createdAt,
		tokenEndpointAuthMethod: 'none',
		applicationType: 'native',
		requirePKCE: true,
		skipConsent: true,
		subjectType: 'public',
		responseTypes: '["code"]',
		disabled: false,
	};
	const fleet = {
		...native,
		name: 'Owner fleet CLI',
		grantTypes: '["authorization_code","refresh_token"]',
		scopes: '["fleet:admin","offline_access"]',
		redirectUris: JSON.stringify([configuration.ownerCliRedirectUri]),
	};
	const enrollmentId = ids.nextId();
	const clients: (typeof oauthClient.$inferInsert)[] = [
		{ ...fleet, id: ids.nextId(), clientId: configuration.ownerFleetCliClientId },
		{ ...fleet, id: ids.nextId(), clientId: 'disabled-fleet', disabled: true },
		{
			...native,
			id: ids.nextId(),
			clientId: configuration.adminPageClientId,
			name: 'Organization admin page',
			redirectUris: JSON.stringify([configuration.issuer + '/organization-admin/callback']),
			scopes: '["fleet:admin"]',
			grantTypes: '["authorization_code"]',
		},
		{
			id: ids.nextId(),
			clientId: enrollmentId,
			createdAt,
			updatedAt: createdAt,
			tokenEndpointAuthMethod: 'none',
			skipConsent: true,
			redirectUris: '[]',
			grantTypes: '["refresh_token"]',
			scopes: '["offline_access"]',
			metadata: JSON.stringify({
				kind: 'machineEnrollment',
				organizationId: ids.nextId(),
				enrollmentId,
			}),
		},
		{
			...native,
			id: ids.nextId(),
			clientId: 'web-client',
			name: 'First-party web application',
			tokenEndpointAuthMethod: 'client_secret_basic',
			applicationType: 'web',
			enableEndSession: true,
			redirectUris: '["https://app.example.invalid/callback"]',
			scopes: '["web:session"]',
			grantTypes: '["authorization_code"]',
		},
	];
	// Each near match differs in just one field of the migration predicate.
	const nearMatches = [
		{ grantTypes: '["refresh_token","authorization_code"]' },
		{ scopes: '["offline_access","fleet:admin"]' },
		{ applicationType: 'web' },
		{ tokenEndpointAuthMethod: 'client_secret_basic' },
		{ requirePKCE: false },
		{ skipConsent: false },
	];
	for (const change of nearMatches) {
		clients.push({ ...fleet, ...change, id: ids.nextId(), clientId: ids.nextId() });
	}
	// Six fleet profiles in one statement exceed D1's 100-parameter limit.
	const database = context.openDatabase();
	await clients.reduce<Promise<void>>(async (previous, client) => {
		await previous;
		await database.insert(oauthClient).values(client);
	}, Promise.resolve());
	return readDeviceLoginClients(context);
}

export async function exerciseUpgradedFleetClient(context: StorageCaseContext): Promise<{
	readonly bootstrapStatus: number;
	readonly complete: boolean;
	readonly startStatus: number;
	readonly issued: boolean;
}> {
	context.setTime(initialSignInTestTime);
	const personId = await createStoragePerson(context, storageCaseOwnerEmail);
	const organizationId = await createStorageMembership(context, personId);
	const props = storageProviderProperties(context, organizationId);
	const { issuer, ownerFleetCliClientId, centralAdminAudience } = props.configuration;
	const cookie = await nativeProofCookie({
		context,
		personId,
		organizationId,
		confirmation: 'app',
	});
	const handler = createSignInHttpHandler(props);
	const bootstrap = await handler(
		new Request(issuer + '/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { cookie, origin: issuer, 'content-type': 'application/json' },
			body: '{}',
		}),
	);
	const start = await handler(
		new Request(issuer + '/api/auth/device/code', {
			method: 'POST',
			body: new URLSearchParams({
				client_id: ownerFleetCliClientId,
				organization_id: organizationId,
				resource: centralAdminAudience,
				scope: 'fleet:admin offline_access',
			}),
		}),
	);
	return {
		bootstrapStatus: bootstrap.status,
		complete: z.object({ kind: z.literal('complete') }).safeParse(await bootstrap.json()).success,
		startStatus: start.status,
		issued: z
			.strictObject({
				device_code: z.string().min(1),
				user_code: z.string().min(1),
				verification_uri: z.literal(issuer + '/device'),
				expires_in: z.literal(600),
				interval: z.literal(5),
			})
			.safeParse(await start.json()).success,
	};
}
