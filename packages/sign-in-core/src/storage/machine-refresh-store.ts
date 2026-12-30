import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { parseMachineEnrollmentMetadata } from '#sign-in-core/machine-login/machine-login-contracts';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import {
	oauthClient,
	oauthClientResource,
	oauthResource,
	user,
} from '#sign-in-core/storage/sign-in-schema';

const storedStringsSchema = z.array(z.string());

export function storedOAuthListIncludes(value: string | null, member: string): boolean {
	if (value === null) return false;
	const stored: unknown = JSON.parse(value);
	return storedStringsSchema.parse(stored).includes(member);
}

export async function machineRefreshClientIsEnabled(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly clientId: string;
	readonly organizationId: string;
}): Promise<boolean> {
	const [client] = await props
		.openDatabase()
		.select()
		.from(oauthClient)
		.where(eq(oauthClient.clientId, props.clientId))
		.limit(1);
	if (
		client === undefined ||
		client.disabled ||
		client.tokenEndpointAuthMethod !== 'none' ||
		!storedOAuthListIncludes(client.grantTypes, 'refresh_token')
	)
		return false;
	const metadata = parseMachineEnrollmentMetadata(client.metadata);
	return (
		metadata?.enrollmentId === props.clientId && metadata.organizationId === props.organizationId
	);
}

/** Whether a resource is enabled and linked to the client that refreshes for it. */
export async function refreshResourceIsEnabled(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly clientId: string;
	readonly audience: string;
}): Promise<boolean> {
	const [resource] = await props
		.openDatabase()
		.select({ disabled: oauthResource.disabled })
		.from(oauthResource)
		.innerJoin(oauthClientResource, eq(oauthResource.identifier, oauthClientResource.resourceId))
		.where(
			and(
				eq(oauthResource.identifier, props.audience),
				eq(oauthClientResource.clientId, props.clientId),
			),
		)
		.limit(1);
	return resource !== undefined && !resource.disabled;
}

export async function machineRefreshUserExists(
	openDatabase: SignInDatabaseFactory,
	userId: string,
): Promise<boolean> {
	const rows = await openDatabase()
		.select({ id: user.id })
		.from(user)
		.where(eq(user.id, userId))
		.limit(1);
	return rows.length === 1;
}
