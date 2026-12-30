import {
	importPersonProofKey,
	member,
	oauthRefreshToken,
	personCliLogin,
	runPersonCliLoginBackfill,
	session,
	trustedSignInClientAddressHeader,
} from '@agent-collaboration/sign-in-core';
import { createSignInHttpHandler } from '@agent-collaboration/sign-in-core/better-auth';
import { and, eq, sql } from 'drizzle-orm';
import { base64url } from 'jose';

import type {
	CliAnswer,
	PersonCliClient,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import {
	storageCliClient,
	storageSigningKeys,
} from '#sign-in-test-support/refresh-chains/person-cli-login-storage-cases';
import {
	acknowledgedProvider,
	seededClis,
} from '#sign-in-test-support/refresh-chains/person-cli-upgrade-case';
import {
	cliUpgradeAtMs,
	type CliUpgradeSeed,
	type SeededCli,
} from '#sign-in-test-support/refresh-chains/person-cli-upgrade-seed';
import { approvePersonCliDevice } from '#sign-in-test-support/storage-cases/person-cli-device-redemption-race';
import {
	inspectBuiltStatement,
	type StorageCaseContext,
} from '#sign-in-test-support/storage-cases/storage-case-context';

type StorageProvider = ReturnType<typeof acknowledgedProvider>;
type StorageHandler = ReturnType<typeof createSignInHttpHandler>;

interface NamedCredential {
	readonly organizationId: string;
	readonly loginId: string;
	readonly accessToken: string;
}

interface Cutover {
	readonly provider: StorageProvider;
	readonly handler: StorageHandler;
	readonly adopt: () => ReturnType<typeof runPersonCliLoginBackfill>;
	readonly refresh: (cli: SeededCli) => Promise<CliAnswer>;
	/** The organization and login a successful answer names. */
	readonly named: (cli: SeededCli, answer: CliAnswer) => Promise<NamedCredential>;
	/** The central ticket a refreshed login asks for next. */
	readonly mint: (cli: SeededCli, credential: NamedCredential) => Promise<string>;
	readonly storedToken: (cli: SeededCli) => Promise<unknown>;
}

export async function openCutover(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<Cutover> {
	context.setTime(cliUpgradeAtMs);
	const { platform, openDatabase } = context;
	const provider = acknowledgedProvider(context, seed.soleOrganization.organizationId);
	const handler = createSignInHttpHandler(provider);
	const client = storageCliClient({ context, provider, handler });
	const signingKeys = await storageSigningKeys(provider);
	const macs = Object.values(seededClis(seed)).map((cli) => cli.key.x);
	const macOf = async (cli: SeededCli): Promise<Parameters<PersonCliClient['mintLink']>[0]> => ({
		address: `203.0.113.${1 + macs.indexOf(cli.key.x)}`,
		key: await importPersonProofKey(platform.crypto, cli.key),
	});
	return {
		provider,
		handler,
		adopt: () => runPersonCliLoginBackfill({ openDatabase, platform }),
		refresh: async (cli) => client.refresh(await macOf(cli), cli.refreshToken),
		mint: async (cli, { accessToken, organizationId }) =>
			client.mintLink(await macOf(cli), { accessToken, organizationId, surface: 'cli' }),
		async named(cli, answer) {
			const { key } = await macOf(cli);
			const { accessToken, claims } = await client.readCredentials(answer, key, signingKeys);
			return { organizationId: claims.organization_id, loginId: claims.sid, accessToken };
		},
		async storedToken(cli) {
			const [row] = await openDatabase()
				.select({
					namesItsSession: sql<number>`${oauthRefreshToken.sessionId} is ${cli.sessionId}`,
					chainId: oauthRefreshToken.chainId,
					legacyAdoptionState: oauthRefreshToken.legacyAdoptionState,
				})
				.from(oauthRefreshToken)
				.where(eq(oauthRefreshToken.id, cli.refreshRowId));
			return row;
		},
	};
}

export async function signOutBrowser(
	{ provider, handler }: Pick<Cutover, 'provider' | 'handler'>,
	cookie: string,
): Promise<number> {
	const response = await handler(
		new Request(provider.configuration.issuer + '/api/auth/switchboard/sign-out', {
			method: 'POST',
			headers: { cookie, origin: provider.configuration.issuer, 'sec-fetch-site': 'same-origin' },
		}),
	);
	await response.arrayBuffer();
	return response.status;
}

async function sessionRows(context: StorageCaseContext, sessionId: string): Promise<number> {
	return (
		await context
			.openDatabase()
			.select({ id: session.id })
			.from(session)
			.where(eq(session.id, sessionId))
	).length;
}

/** The adoption's last write fails once, and a browser sign-out is the first thing that follows. */
export async function exerciseFailedCutover(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<unknown> {
	const cutover = await openCutover(context, seed);
	const { soleOrganization, signedOut, expiredSession } = seed;
	const database = context.openDatabase();
	// The adoption's other writes happen before this one fails, so their rollback is part of the proof.
	await database.run(sql`CREATE TRIGGER fail_cli_login_cutover
		BEFORE UPDATE OF legacy_adoption_state ON oauthRefreshToken
		WHEN NEW.legacy_adoption_state = 'deferred'
		BEGIN SELECT RAISE(ABORT, 'fixture cutover fault'); END`);
	const failed = await cutover.adopt();
	const loginsAfterFailure = (await database.select().from(personCliLogin)).length;
	const refusedSignOut = await signOutBrowser(cutover, soleOrganization.cookie);
	const afterRefusal = {
		sessions: await sessionRows(context, soleOrganization.sessionId),
		token: await cutover.storedToken(soleOrganization),
	};
	await database.run(sql`DROP TRIGGER fail_cli_login_cutover`);
	const recovered = await cutover.adopt();
	const signOut = await signOutBrowser(cutover, soleOrganization.cookie);
	const sessionsAfterSignOut = await sessionRows(context, soleOrganization.sessionId);
	const refreshed = await cutover.named(soleOrganization, await cutover.refresh(soleOrganization));
	return {
		failed,
		loginsAfterFailure,
		refusedSignOut,
		afterRefusal,
		recovered,
		signOut,
		sessionsAfterSignOut,
		refreshed: {
			organizationKept: refreshed.organizationId === soleOrganization.organizationId,
			loginOwnsToken: refreshed.loginId === soleOrganization.refreshRowId,
		},
		alreadyEnded: [await cutover.refresh(signedOut), await cutover.refresh(expiredSession)],
	};
}

/**
 * The cutover skips two logins it cannot be sure of. The person then leaves the organization both
 * were in, which leaves one organization that a second run could take for the certain one.
 */
export async function exerciseRepeatedCutover(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<unknown> {
	const cutover = await openCutover(context, seed);
	const {
		loopbackSeveralOrganizations: unselected,
		conflictingDeviceOrganizations: selected,
		twoMacs: { otherOrganizationId },
	} = seed;
	const database = context.openDatabase();
	const first = await cutover.adopt();
	const skipped = [await cutover.storedToken(unselected), await cutover.storedToken(selected)];
	await database
		.delete(member)
		.where(
			and(
				eq(member.userId, unselected.personId),
				eq(member.organizationId, unselected.organizationId),
			),
		);
	const selectOrganization = async (
		sessionId: string,
		organizationId: string | null,
	): Promise<unknown> =>
		database
			.update(session)
			.set({ activeOrganizationId: organizationId })
			.where(eq(session.id, sessionId));
	await selectOrganization(unselected.sessionId, null);
	await selectOrganization(selected.sessionId, otherOrganizationId);
	const repeated = await cutover.adopt();
	const stillSkipped = [await cutover.storedToken(unselected), await cutover.storedToken(selected)];
	const withoutSelection = await cutover.refresh(unselected);
	const afterRefusal = await cutover.storedToken(unselected);
	const withSelection = await cutover.named(selected, await cutover.refresh(selected));
	const [adopted] = await database
		.select()
		.from(personCliLogin)
		.where(eq(personCliLogin.id, withSelection.loginId));
	return {
		first,
		skipped,
		repeated,
		stillSkipped,
		withoutSelection,
		afterRefusal,
		withSelection: {
			selectedOrganization: withSelection.organizationId === otherOrganizationId,
			storedOrganization: adopted?.organizationId === otherOrganizationId,
			token: await cutover.storedToken(selected),
		},
	};
}

/** What an interrupted exchange meets: another startup's adoption, or its own browser's sign-out. */
export type LoopbackInterruption = 'adoption' | 'browser-session-ended';

/** Holds a loopback exchange after the provider stored its token and before the token is bound. */
export async function interruptLoopbackExchange(
	context: StorageCaseContext,
	interruption: LoopbackInterruption,
): Promise<unknown> {
	const address = interruption === 'adoption' ? '203.0.113.101' : '203.0.113.102';
	const { cookie, key, organizationId } = await approvePersonCliDevice(context, address);
	const provider = acknowledgedProvider(context, organizationId);
	const handler = createSignInHttpHandler(provider);
	const client = storageCliClient({ context, provider, handler });
	const { platform, openDatabase } = context;
	const database = openDatabase();
	const grant = await authorizeLoopback({ context, provider, handler, cookie, address });
	let held: unknown;
	context.beforeAtomic(async (group) => {
		if (!inspectBuiltStatement(group[0]).sql.startsWith('insert into "person_cli_login"')) return;
		context.beforeAtomic(null);
		const readUnbound = async (): Promise<unknown> =>
			database
				.select({
					chainId: oauthRefreshToken.chainId,
					legacyAdoptionState: oauthRefreshToken.legacyAdoptionState,
				})
				.from(oauthRefreshToken);
		const stored = await readUnbound();
		const interrupted =
			interruption === 'adoption'
				? { adoption: await runPersonCliLoginBackfill({ openDatabase, platform }) }
				: {
						signOut: await signOutBrowser({ provider, handler }, cookie),
						sessionsLeft: (await database.select({ id: session.id }).from(session)).length,
					};
		held = { stored, ...interrupted, afterwards: await readUnbound() };
	});
	const mac = { address, key };
	const answer = await client.token(mac, grant);
	context.beforeAtomic(null);
	const logins = await database.select({ id: personCliLogin.id }).from(personCliLogin);
	if (answer.status !== 200) return { held, answer, logins: logins.length };
	const signingKeys = await storageSigningKeys(provider);
	const issued = await client.readCredentials(answer, key, signingKeys);
	const signOut = await signOutBrowser({ provider, handler }, cookie);
	const sessionsLeft = (await database.select({ id: session.id }).from(session)).length;
	const refreshed = await client.readCredentials(
		await client.refresh(mac, issued.refreshToken),
		key,
		signingKeys,
	);
	return {
		held,
		loginNamed: logins.map(({ id }) => id === issued.claims.sid),
		signOut,
		sessionsLeft,
		sameLogin: refreshed.claims.sid === issued.claims.sid,
		minted: await client.mintLink(mac, {
			accessToken: refreshed.accessToken,
			organizationId,
			surface: 'cli',
		}),
	};
}

/** The signed-in browser's authorization, as the grant the CLI then exchanges. */
async function authorizeLoopback(props: {
	readonly context: StorageCaseContext;
	readonly provider: StorageProvider;
	readonly handler: StorageHandler;
	readonly cookie: string;
	readonly address: string;
}): Promise<Parameters<PersonCliClient['token']>[1]> {
	const { crypto, ids } = props.context.platform;
	const { issuer, ownerFleetCliClientId, centralAdminAudience, ownerCliRedirectUri } =
		props.provider.configuration;
	const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: ownerFleetCliClientId,
		redirect_uri: ownerCliRedirectUri,
		scope: 'fleet:admin offline_access',
		resource: centralAdminAudience,
		state: ids.nextId(),
		code_challenge: base64url.encode(new Uint8Array(challenge)),
		code_challenge_method: 'S256',
	});
	const authorized = await props.handler(
		new Request(`${issuer}/api/auth/oauth2/authorize?${query.toString()}`, {
			headers: {
				cookie: props.cookie,
				accept: 'text/html',
				'sec-fetch-mode': 'navigate',
				[trustedSignInClientAddressHeader]: props.address,
			},
		}),
	);
	const location = authorized.headers.get('location');
	const code = location === null ? null : new URL(location, issuer).searchParams.get('code');
	if (code === null)
		throw new Error(`Authorization gave no code: ${authorized.status} ${location ?? ''}`);
	return {
		grant_type: 'authorization_code',
		code,
		code_verifier: verifier,
		redirect_uri: ownerCliRedirectUri,
	};
}
