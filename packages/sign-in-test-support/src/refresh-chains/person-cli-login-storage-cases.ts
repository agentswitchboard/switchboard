import {
	oauthRefreshToken,
	personCliLogin,
	trustedSignInClientAddressHeader,
	type AtomicStatementGroup,
	type PersonProofKey,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	readSignInJwksResponse,
	type SignInProviderProps,
} from '@agent-collaboration/sign-in-core/better-auth';
import { eq } from 'drizzle-orm';
import { createLocalJWKSet } from 'jose';
import { z } from 'zod';

import {
	createPersonCliClient,
	type CliAnswer,
	type CliCredentials,
	type PersonCliClient,
} from '#sign-in-test-support/refresh-chains/person-cli-client';
import { redemptionBarrier } from '#sign-in-test-support/storage-cases/device-redemption-race';
import { approvePersonCliDevice } from '#sign-in-test-support/storage-cases/person-cli-device-redemption-race';
import {
	inspectBuiltStatement,
	type StorageCaseContext,
} from '#sign-in-test-support/storage-cases/storage-case-context';

const minuteMs = 60 * 1000;
const hourMs = 60 * minuteMs;

export const personCliLoginScenarioSchema = z.enum([
	'successor-used-before-slide',
	'rotation-race',
	'legacy-adoption-race',
	'release-store-unavailable',
	'release-deadline-before-read',
	'release-deadline-after-read',
]);
export type PersonCliLoginScenario = z.infer<typeof personCliLoginScenarioSchema>;

type StorageProviderProps = Omit<SignInProviderProps, 'authority' | 'generatedClientId'>;
type SignInHandler = (request: Request) => Promise<Response>;

/** The CLI's requests into one in-process production handler. */
export function storageCliClient(props: {
	readonly context: StorageCaseContext;
	readonly provider: StorageProviderProps;
	readonly handler?: SignInHandler;
}): PersonCliClient {
	const { configuration } = props.provider;
	const { platform } = props.context;
	const handler = props.handler ?? createSignInHttpHandler(props.provider);
	const send = (address: string, pathname: string, init: RequestInit): Promise<Response> => {
		const headers = new Headers(init.headers);
		headers.set(trustedSignInClientAddressHeader, address);
		return handler(new Request(configuration.issuer + pathname, { ...init, headers }));
	};
	return createPersonCliClient({
		issuer: configuration.issuer,
		clientId: configuration.ownerFleetCliClientId,
		audience: configuration.centralAdminAudience,
		crypto: platform.crypto,
		nextId: () => platform.ids.nextId(),
		now: () => platform.clock.now(),
		send,
		async postJson(address, pathname, init) {
			const response = await send(address, pathname, { method: 'POST', ...init });
			return { status: response.status, body: z.unknown().parse(await response.json()) };
		},
	});
}

export async function storageSigningKeys(
	provider: StorageProviderProps,
): Promise<ReturnType<typeof createLocalJWKSet>> {
	return createLocalJWKSet(
		z
			.object({ keys: z.array(z.looseObject({ kty: z.string() })) })
			.parse(await (await readSignInJwksResponse(provider)).json()),
	);
}

interface SignedInCli {
	readonly provider: StorageProviderProps;
	readonly client: PersonCliClient;
	readonly mac: { readonly address: string; readonly key: PersonProofKey };
	readonly first: CliCredentials;
	readonly read: (answer: CliAnswer) => Promise<CliCredentials>;
}

async function signInCli(context: StorageCaseContext): Promise<SignedInCli> {
	const approved = await approvePersonCliDevice(context);
	const client = storageCliClient({ context, provider: approved.props });
	const mac = { address: '192.0.2.10', key: approved.key };
	const issued = await client.token(mac, {
		grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
		device_code: approved.deviceCode,
	});
	const signingKeys = await storageSigningKeys(approved.props);
	const read = (answer: CliAnswer): Promise<CliCredentials> =>
		client.readCredentials(answer, mac.key, signingKeys);
	return { provider: approved.props, client, mac, first: await read(issued), read };
}

type AtomicStep = 'rotation' | 'slide' | 'revocation' | 'other';

function atomicStep([first]: AtomicStatementGroup): AtomicStep {
	const statement = inspectBuiltStatement(first).sql;
	// Only a rotation stamps the row it retires; a slide moves an expiry.
	if (statement.startsWith('update "oauthRefreshToken" set'))
		return statement.includes('"rotatedAt" = ') ? 'rotation' : 'slide';
	return statement.startsWith('delete from "oauthAccessToken"') ? 'revocation' : 'other';
}

interface StoredChain {
	readonly logins: readonly (typeof personCliLogin.$inferSelect)[];
	readonly refreshTokens: readonly (typeof oauthRefreshToken.$inferSelect)[];
}

async function readStoredChain(context: StorageCaseContext): Promise<StoredChain> {
	const database = context.openDatabase();
	return {
		logins: await database.select().from(personCliLogin),
		refreshTokens: await database
			.select()
			.from(oauthRefreshToken)
			.orderBy(oauthRefreshToken.createdAt, oauthRefreshToken.id),
	};
}

/**
 * The successor is used after a replay read it as unused and before the replay moves its expiry.
 * The replay's clock is ahead, so a slide that wrote either row would leave a later expiry.
 */
async function useSuccessorBeforeSlide(context: StorageCaseContext): Promise<unknown> {
	const { client, mac, first, read } = await signInCli(context);
	const signedInAt = context.platform.clock.now();
	const successor = await read(await client.refresh(mac, first.refreshToken));
	context.setTime(signedInAt + hourMs);
	const steps: AtomicStep[] = [];
	let afterUse: StoredChain | undefined;
	let beforeRevocation: StoredChain | undefined;
	let useStatus: number | undefined;
	let using = false;
	context.beforeAtomic(async (group) => {
		if (using) return;
		const step = atomicStep(group);
		if (step === 'other') return;
		steps.push(step);
		if (step === 'slide') {
			using = true;
			context.setTime(signedInAt + 30 * minuteMs);
			useStatus = (await client.refresh(mac, successor.refreshToken)).status;
			context.setTime(signedInAt + hourMs);
			using = false;
			afterUse = await readStoredChain(context);
		} else beforeRevocation = await readStoredChain(context);
	});
	const replay = await client.refresh(mac, first.refreshToken);
	context.beforeAtomic(null);
	const final = await readStoredChain(context);
	return {
		steps,
		useStatus,
		slideWroteNothing:
			afterUse !== undefined && JSON.stringify(afterUse) === JSON.stringify(beforeRevocation),
		tokensBeforeRevocation: beforeRevocation?.refreshTokens.length,
		replay,
		tokensAfter: final.refreshTokens.length,
		loginEnded: final.logins.map((login) => login.revokedAt !== null),
	};
}

/**
 * Two refreshes of one token are both about to commit. With `legacy` the token is from before 0009
 * and has no login yet, so each refresh also prepared a login of its own.
 */
async function raceRotation(context: StorageCaseContext, legacy: boolean): Promise<unknown> {
	const { client, mac, first, read } = await signInCli(context);
	const database = context.openDatabase();
	const [login] = await database.select().from(personCliLogin);
	if (login === undefined) throw new Error('The CLI sign-in stored no login');
	if (legacy) {
		await database
			.update(oauthRefreshToken)
			.set({ chainId: null, sessionId: login.approvingSessionId });
		await database.delete(personCliLogin).where(eq(personCliLogin.id, login.id));
	}
	const barrier = redemptionBarrier(2);
	context.beforeAtomic(async (group) => {
		if (atomicStep(group) === 'rotation') await barrier.entered();
	});
	const racing = Array.from({ length: 2 }, () => client.refresh(mac, first.refreshToken));
	const premature = Promise.race(racing).then((answer) => {
		throw new Error('A refresh answered before both reached the store: ' + String(answer.status));
	});
	try {
		await Promise.race([barrier.reached, premature]);
	} finally {
		barrier.releaseAll();
		await Promise.allSettled(racing);
		context.beforeAtomic(null);
	}
	const answers = await Promise.all((await Promise.all(racing)).map(read));
	const stored = await readStoredChain(context);
	const adopted = stored.logins[0]?.id;
	return {
		logins: stored.logins.length,
		tokens: stored.refreshTokens.length,
		sameSuccessor: new Set(answers.map((answer) => answer.refreshToken)).size === 1,
		namesStoredLogin: answers.map((answer) => answer.claims.sid === adopted),
		organizationKept: answers.map(
			(answer) => answer.claims.organization_id === first.claims.organization_id,
		),
	};
}

/** The rotation commits, and then the release fence cannot let its answer go. */
async function failReleaseAfterRotation(
	context: StorageCaseContext,
	fault: Extract<PersonCliLoginScenario, `release-${string}`>,
): Promise<unknown> {
	const { provider, client, mac, first, read } = await signInCli(context);
	const { authorizations } = context.store;
	const passDeadline = (): void => context.setTime(context.platform.clock.now() + 301_000);
	let activityReads = 0;
	const faulted = storageCliClient({
		context,
		provider: {
			...provider,
			store: {
				...context.store,
				authorizations: {
					...authorizations,
					async readPersonCliLoginActivity(...identity) {
						activityReads += 1;
						if (fault === 'release-store-unavailable')
							return { kind: 'store-unavailable', reason: 'database-error' };
						const activity = await authorizations.readPersonCliLoginActivity(...identity);
						if (fault === 'release-deadline-after-read') passDeadline();
						return activity;
					},
				},
			},
		},
	});
	if (fault === 'release-deadline-before-read')
		context.beforeAtomic(async (group) => {
			if (atomicStep(group) === 'rotation') passDeadline();
		});
	const withheld = await faulted.refresh(mac, first.refreshToken);
	context.beforeAtomic(null);
	const committed = await readStoredChain(context);
	const retried = await read(await client.refresh(mac, first.refreshToken));
	const afterRetry = await readStoredChain(context);
	return {
		withheld,
		activityReads,
		tokensCommitted: committed.refreshTokens.length,
		retriedSameLogin: retried.claims.sid === first.claims.sid,
		tokensAfterRetry: afterRetry.refreshTokens.length,
	};
}

export async function exercisePersonCliLogin(
	context: StorageCaseContext,
	scenario: PersonCliLoginScenario,
): Promise<unknown> {
	switch (scenario) {
		case 'successor-used-before-slide':
			return useSuccessorBeforeSlide(context);
		case 'rotation-race':
			return raceRotation(context, false);
		case 'legacy-adoption-race':
			return raceRotation(context, true);
		case 'release-store-unavailable':
		case 'release-deadline-before-read':
		case 'release-deadline-after-read':
			return failReleaseAfterRotation(context, scenario);
	}
	return scenario satisfies never;
}
