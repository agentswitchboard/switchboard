import {
	importPersonProofKey,
	oauthAccessToken,
	oauthRefreshToken,
	personCliLogin,
	runPersonCliLoginBackfill,
	session,
	signInConfigurationSchema,
	type PersonProofKey,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	machineTokenDecisionSchema,
	machineTokenResponseSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';

import type { CliAnswer } from '#sign-in-test-support/refresh-chains/person-cli-client';
import {
	storageCliClient,
	storageSigningKeys,
} from '#sign-in-test-support/refresh-chains/person-cli-login-storage-cases';
import {
	cliUpgradeAtMs,
	upgradedMachineAudience,
	type CliUpgradeSeed,
	type SeededCli,
} from '#sign-in-test-support/refresh-chains/person-cli-upgrade-seed';
import type { StorageCaseContext } from '#sign-in-test-support/storage-cases/storage-case-context';
import { storageProviderProperties } from '#sign-in-test-support/storage-cases/storage-provider-fixture';

const secondMs = 1000;
const hourMs = 3600 * secondMs;
const dayMs = 24 * hourMs;

type SeededCliName =
	| 'soleOrganization'
	| 'firstMac'
	| 'secondMac'
	| 'loopbackSeveralOrganizations'
	| 'conflictingDeviceOrganizations'
	| 'signedOut'
	| 'expiredSession'
	| 'explicitlyRevoked';

export function seededClis(seed: CliUpgradeSeed): Readonly<Record<SeededCliName, SeededCli>> {
	return {
		soleOrganization: seed.soleOrganization,
		firstMac: seed.twoMacs.first,
		secondMac: seed.twoMacs.second,
		loopbackSeveralOrganizations: seed.loopbackSeveralOrganizations,
		conflictingDeviceOrganizations: seed.conflictingDeviceOrganizations,
		signedOut: seed.signedOut,
		expiredSession: seed.expiredSession,
		explicitlyRevoked: seed.explicitlyRevoked,
	};
}

/** Central takes each pending revision, which sign-in delivers before a mint or a machine decision. */
export function acknowledgedProvider(
	context: StorageCaseContext,
	organizationId: string,
): ReturnType<typeof storageProviderProperties> {
	const provider = storageProviderProperties(context, organizationId);
	return {
		...provider,
		platform: {
			...provider.platform,
			centralClient: {
				...provider.platform.centralClient,
				pushAuthorizationRevision: async ({ revision }) => ({
					kind: 'acknowledged',
					acknowledgedRevision: revision,
				}),
			},
		},
	};
}

/** A signed-in page's own request, answered by its status. */
export async function postFromBrowser(
	{
		provider,
		handler,
	}: {
		readonly provider: ReturnType<typeof storageProviderProperties>;
		readonly handler: ReturnType<typeof createSignInHttpHandler>;
	},
	cookie: string,
	request: { readonly pathname: string; readonly body: Readonly<Record<string, string>> },
): Promise<number> {
	const { issuer } = provider.configuration;
	const response = await handler(
		new Request(issuer + request.pathname, {
			method: 'POST',
			headers: {
				cookie,
				origin: issuer,
				'sec-fetch-site': 'same-origin',
				'content-type': 'application/json',
			},
			body: JSON.stringify(request.body),
		}),
	);
	await response.arrayBuffer();
	return response.status;
}

/** Adopts the seeded logins after 0009, then uses each one the way its Mac would. */
export async function exerciseUpgradedCliLogins(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<unknown> {
	const { platform } = context;
	const database = context.openDatabase();
	const clis = seededClis(seed);
	const provider = acknowledgedProvider(context, seed.soleOrganization.organizationId);
	const handler = createSignInHttpHandler(provider);
	const client = storageCliClient({ context, provider, handler });
	const signingKeys = await storageSigningKeys(provider);
	const at = (offsetMs: number): void => context.setTime(cliUpgradeAtMs + offsetMs);
	const keys = new Map<SeededCliName, PersonProofKey>();
	const macFor = async (
		name: SeededCliName,
	): Promise<{ readonly address: string; readonly key: PersonProofKey }> => {
		const key = keys.get(name) ?? (await importPersonProofKey(platform.crypto, clis[name].key));
		keys.set(name, key);
		return { address: `192.0.2.${10 + Object.keys(clis).indexOf(name)}`, key };
	};
	/** Both tickets a token the last release issued can still ask for. */
	const mintWithReleasedToken = async (
		name: SeededCliName,
	): Promise<{ readonly cli: string; readonly tuiGateway: string }> => {
		const mac = await macFor(name);
		const mint = (surface: 'cli' | 'tui-gateway'): Promise<string> =>
			client.mintLink(mac, {
				accessToken: clis[name].accessToken,
				organizationId: clis[name].organizationId,
				surface,
			});
		return { cli: await mint('cli'), tuiGateway: await mint('tui-gateway') };
	};
	const refresh = async (name: SeededCliName): Promise<CliAnswer> =>
		client.refresh(await macFor(name), clis[name].refreshToken);
	/** What a successful refresh keeps from the seeded login, and how far it slid. */
	const continued = async (name: SeededCliName): Promise<unknown> => {
		const mac = await macFor(name);
		const { claims } = await client.readCredentials(await refresh(name), mac.key, signingKeys);
		const [login] = await database
			.select()
			.from(personCliLogin)
			.where(eq(personCliLogin.id, claims.sid));
		return {
			organizationKept: claims.organization_id === clis[name].organizationId,
			loginOwnsToken: claims.sid === clis[name].refreshRowId,
			slidDays: ((login?.expiresAt.getTime() ?? 0) - platform.clock.now()) / dayMs,
			confirmationKept: claims.second_factor_at !== undefined,
		};
	};
	const fromBrowser = (
		cookie: string,
		pathname: string,
		body: Readonly<Record<string, string>>,
	): Promise<number> => postFromBrowser({ provider, handler }, cookie, { pathname, body });

	at(0);
	const adoptions = [
		await runPersonCliLoginBackfill({ openDatabase: context.openDatabase, platform }),
		await runPersonCliLoginBackfill({ openDatabase: context.openDatabase, platform }),
	];
	const logins = await database.select().from(personCliLogin);
	const adopted = Object.entries(clis).map(([name, cli]) => {
		const login = logins.find((candidate) => candidate.id === cli.refreshRowId);
		return [name, login === undefined ? null : login.organizationId === cli.organizationId];
	});
	const keptRefreshRows = await database
		.select({ id: oauthRefreshToken.id })
		.from(oauthRefreshToken);
	const keptAccessRows = await database.select({ id: oauthAccessToken.id }).from(oauthAccessToken);
	const rowsDeleted =
		seed.refreshRowIds.filter((id) => !keptRefreshRows.some((row) => row.id === id)).length +
		seed.accessRowIds.filter((id) => !keptAccessRows.some((row) => row.id === id)).length;

	at(30 * secondMs);
	const browserAnswers = [
		await fromBrowser(seed.twoMacs.cookie, '/api/auth/organization/set-active', {
			organizationId: seed.twoMacs.otherOrganizationId,
		}),
		await fromBrowser(seed.twoMacs.cookie, '/api/auth/switchboard/sign-out', {}),
		await fromBrowser(seed.soleOrganization.cookie, '/api/auth/switchboard/sign-out', {}),
	];
	const browserSessionsLeft = (
		await database
			.select({ id: session.id })
			.from(session)
			.where(inArray(session.id, [clis.soleOrganization.sessionId, clis.firstMac.sessionId]))
	).length;

	// Tokens the last release issued are still in flight, and name a browser session.
	at(60 * secondMs);
	const inFlight = {
		soleOrganization: await mintWithReleasedToken('soleOrganization'),
		firstMac: await mintWithReleasedToken('firstMac'),
		secondMac: await mintWithReleasedToken('secondMac'),
		beforeRevocation: await mintWithReleasedToken('explicitlyRevoked'),
		revocation: (
			await client.revoke(
				(await macFor('explicitlyRevoked')).address,
				clis.explicitlyRevoked.refreshToken,
			)
		).status,
		afterRevocation: await mintWithReleasedToken('explicitlyRevoked'),
		afterRevocationSessionsLeft: (
			await database
				.select({ id: session.id })
				.from(session)
				.where(eq(session.id, clis.explicitlyRevoked.sessionId))
		).length,
	};
	const loopbackSeveralOrganizations = await continued('loopbackSeveralOrganizations');

	at(5 * hourMs);
	const afterBrowserSessionsEnded = {
		soleOrganization: await continued('soleOrganization'),
		firstMac: await continued('firstMac'),
		secondMac: await continued('secondMac'),
		conflictingDeviceOrganizations: await refresh('conflictingDeviceOrganizations'),
		signedOut: await refresh('signedOut'),
		expiredSession: await refresh('expiredSession'),
	};
	const loginsForEndedSessions = (await database.select().from(personCliLogin)).filter((login) =>
		[clis.signedOut.personId, clis.expiredSession.personId].some((id) => id === login.userId),
	).length;

	at(12 * hourMs);
	return {
		adoptions,
		adopted: Object.fromEntries(adopted),
		rowsDeleted,
		browserAnswers,
		browserSessionsLeft,
		inFlight,
		loopbackSeveralOrganizations,
		afterBrowserSessionsEnded,
		loginsForEndedSessions,
		machine: await replayMachineToken(context, seed),
	};
}

/** Opens the record the last release sealed, then uses the successor so that a new one is sealed. */
async function replayMachineToken(
	context: StorageCaseContext,
	seed: CliUpgradeSeed,
): Promise<unknown> {
	const { machine } = seed;
	const provider = acknowledgedProvider(context, seed.soleOrganization.organizationId);
	const handler = createSignInHttpHandler({
		...provider,
		configuration: signInConfigurationSchema.parse({
			...provider.configuration,
			machineLogin: {
				routerClientId: context.platform.ids.nextId(),
				machineAudience: upgradedMachineAudience,
				linkUrlTemplate: 'https://central.example.invalid/v1/organizations/{organization_id}/link',
			},
		}),
		machineLoginDecisions: {
			decideDeviceLogin: async () => {
				throw new Error('A refresh must not ask for an approval');
			},
			decideMachineToken: async () => {
				const decidedAt = Math.floor(context.platform.clock.now() / secondMs);
				return {
					kind: 'answered',
					decision: machineTokenDecisionSchema.parse({
						result: 'grant',
						machineId: context.platform.ids.nextId(),
						enrollmentId: machine.enrollmentId,
						decidedAt,
						grantExpiresAt: decidedAt + 3600,
					}),
				};
			},
		},
	});
	const refresh = async (refreshToken: string): Promise<string> => {
		const response = await handler(
			new Request(provider.configuration.issuer + '/api/auth/oauth2/token', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({
					grant_type: 'refresh_token',
					client_id: machine.enrollmentId,
					refresh_token: refreshToken,
				}).toString(),
			}),
		);
		if (!response.ok)
			throw new Error(`Machine refresh refused: ${response.status} ${await response.text()}`);
		return z
			.object({ refresh_token: machineTokenResponseSchema.shape.refresh_token })
			.parse(await response.json()).refresh_token;
	};
	const replayed = await refresh(machine.usedRefreshToken);
	const next = await refresh(replayed);
	const records = await context
		.openDatabase()
		.select({ stored: oauthRefreshToken.rotationReplayResponse })
		.from(oauthRefreshToken)
		.where(
			and(
				eq(oauthRefreshToken.clientId, machine.enrollmentId),
				isNotNull(oauthRefreshToken.rotationReplayResponse),
			),
		);
	return {
		releasedRecordOpened: replayed === machine.successorRefreshToken,
		newRecordsSealed: records.map(({ stored }) => stored?.startsWith('v1:')),
		newRecordOpened: (await refresh(replayed)) === next,
	};
}
