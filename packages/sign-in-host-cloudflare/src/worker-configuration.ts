import {
	signInConfigurationSchema,
	createSignInStore,
	createSignInSigningKeyCustody,
	recoveryOperatorKeysSchema,
	type SignInSlotInputs,
	createCentralLinkClient,
	createMachineLoginDecisionsClient,
	isProductionSignInIssuer,
	parseStagingVerificationSecret,
	type SignInObservation,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInSigningServices,
	resignWithRecoveryBindings,
	type SigningRecoveryBootstrap,
	type SignInHttpConfiguration,
} from '@agent-collaboration/sign-in-core/better-auth';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { z } from 'zod';

import { createBindingRequestLimiter } from '#sign-in-host-cloudflare/binding-request-limiter';
import { createCloudflareSignInPqCrypto } from '#sign-in-host-cloudflare/pq-crypto-adapter';
import {
	openSignInDatabase,
	createD1AtomicRunner,
} from '#sign-in-host-cloudflare/sign-in-database';

import type { WorkerSlotBindings } from './worker-env-extensions';

export { createD1AtomicRunner, openSignInDatabase };

interface WorkerStaticConfiguration {
	readonly expectedDbIdentity: string;
	readonly slots: SignInSlotInputs;
	readonly configuration: SignInHttpConfiguration['configuration'];
	readonly secret: SignInHttpConfiguration['secret'];
	readonly google: SignInHttpConfiguration['google'];
	readonly github: SignInHttpConfiguration['github'];
	readonly turnstileSecret: SignInHttpConfiguration['turnstileSecret'];
	readonly stagingVerificationSecret: NonNullable<
		SignInHttpConfiguration['stagingVerificationSecret']
	>;
	readonly endSessionSigningKey?: string;
	readonly firstPartyWebClientSecrets?: Readonly<Record<string, string>>;
}
let cachedStaticConfiguration:
	| { readonly key: string; readonly value: WorkerStaticConfiguration }
	| undefined;

function freezeConfiguration(value: unknown): void {
	if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
	for (const child of Object.values(value)) freezeConfiguration(child);
	Object.freeze(value);
}

function readStaticConfiguration(bindings: AuthWorkerEnv): WorkerStaticConfiguration {
	const slots = readSlotInputs(bindings);
	const optionalBindings = z
		.object({
			TURNSTILE_SECRET_KEY: z.string().optional(),
			STAGING_VERIFICATION_SECRET: z.unknown().optional(),
			AUTH_END_SESSION_SIGNING_KEY: z.string().min(32).optional(),
			FIRST_PARTY_WEB_CLIENT_SECRETS: z.string().optional(),
		})
		.parse(bindings);
	const key = JSON.stringify({
		configuration: bindings.SIGN_IN_CONFIGURATION,
		dbIdentity: bindings.SIGN_IN_DB_IDENTITY,
		slots,
		secret: bindings.AUTH_SECRET,
		googleId: bindings.GOOGLE_CLIENT_ID,
		googleSecret: bindings.GOOGLE_CLIENT_SECRET,
		githubId: bindings.GITHUB_CLIENT_ID,
		githubSecret: bindings.GITHUB_CLIENT_SECRET,
		optionalBindings,
	});
	if (cachedStaticConfiguration?.key === key) return cachedStaticConfiguration.value;
	const configuration = signInConfigurationSchema.parse(JSON.parse(bindings.SIGN_IN_CONFIGURATION));
	const turnstileSecret = optionalBindings.TURNSTILE_SECRET_KEY;
	const stagingSecretBinding = optionalBindings.STAGING_VERIFICATION_SECRET;
	if (isProductionSignInIssuer(new URL(configuration.issuer)) && stagingSecretBinding !== undefined)
		throw new Error('Remove the staging verification secret from the production Worker');
	const value: WorkerStaticConfiguration = {
		expectedDbIdentity: z.uuidv7().lowercase().parse(bindings.SIGN_IN_DB_IDENTITY),
		slots,
		...(optionalBindings.AUTH_END_SESSION_SIGNING_KEY === undefined
			? {}
			: { endSessionSigningKey: optionalBindings.AUTH_END_SESSION_SIGNING_KEY }),
		...(optionalBindings.FIRST_PARTY_WEB_CLIENT_SECRETS === undefined
			? {}
			: {
					firstPartyWebClientSecrets: z
						.record(z.string(), z.string().min(32))
						.parse(JSON.parse(optionalBindings.FIRST_PARTY_WEB_CLIENT_SECRETS)),
				}),
		configuration,
		secret: z.string().min(32).parse(bindings.AUTH_SECRET),
		google: {
			clientId: z.string().min(1).parse(bindings.GOOGLE_CLIENT_ID),
			clientSecret: z.string().min(1).parse(bindings.GOOGLE_CLIENT_SECRET),
		},
		github: {
			clientId: z.string().min(1).parse(bindings.GITHUB_CLIENT_ID),
			clientSecret: z.string().min(1).parse(bindings.GITHUB_CLIENT_SECRET),
		},
		turnstileSecret:
			turnstileSecret === undefined || turnstileSecret.length === 0
				? { kind: 'missing' }
				: { kind: 'configured', secretKey: turnstileSecret },
		stagingVerificationSecret: parseStagingVerificationSecret(stagingSecretBinding),
	};
	freezeConfiguration(value);
	cachedStaticConfiguration = { key, value };
	return value;
}

/** Deployment facts come only from the generated Env's protected bindings. */
export function signInWorkerConfiguration(bindings: AuthWorkerEnv): SignInHttpConfiguration {
	let database: ReturnType<typeof openSignInDatabase> | undefined;
	const openDatabase = (): ReturnType<typeof openSignInDatabase> =>
		(database ??= openSignInDatabase(bindings.DB));
	return composeWorkerConfiguration(bindings, openDatabase);
}
function composeWorkerConfiguration(
	bindings: AuthWorkerEnv,
	openDatabase: () => ReturnType<typeof openSignInDatabase>,
): SignInHttpConfiguration {
	const staticConfiguration = readStaticConfiguration(bindings);
	const { configuration } = staticConfiguration;
	const central = {
		fetch: (request: Request): Promise<Response> => bindings.CENTRAL.fetch(request),
	};
	const platform = {
		...createWebSignInCapabilities(),
		centralClient: createCentralLinkClient(central),
		requestLimiter: createBindingRequestLimiter({
			signInAttempts: bindings.SIGN_IN_ATTEMPTS,
			authRequests: bindings.AUTH_REQUESTS,
			personLinkTokens: bindings.PERSON_LINK_TOKENS,
		}),
		runAtomically: createD1AtomicRunner(openDatabase),
		log: logObservation,
	};
	const store = createSignInStore({ openDatabase, platform, ownerEmail: configuration.ownerEmail });
	return {
		...staticConfiguration,
		...createSignInSigningServices({
			...staticConfiguration,
			platform,
			store,
			openDatabase,
			openFreshPrimaryDatabase: () => openSignInDatabase(bindings.DB),
			pqCrypto: createCloudflareSignInPqCrypto(),
		}),
		openDatabase,
		machineLoginDecisions: createMachineLoginDecisionsClient(central),
		platform,
		store,
	};
}

/** The fetch handler's own request preparation, for proof bundles that compose the same path. */
export { workerClientAddressHeaders } from '#sign-in-host-cloudflare/worker-client-address';

function readSlotInputs(bindings: WorkerSlotBindings): SignInSlotInputs {
	if ('SIGN_IN_KEY_WRAP_KEKS' in bindings)
		throw new Error(
			'Replace SIGN_IN_KEY_WRAP_KEKS with SIGN_IN_KEY_WRAP_KEK_SLOT_A and SIGN_IN_KEY_WRAP_KEK_SLOT_B',
		);
	return {
		slotA: bindings.SIGN_IN_KEY_WRAP_KEK_SLOT_A,
		slotB: bindings.SIGN_IN_KEY_WRAP_KEK_SLOT_B,
	};
}
export function readRecoveryBootstrapConfiguration(
	bindings: AuthWorkerEnv,
): SigningRecoveryBootstrap {
	const openFreshPrimaryDatabase = (): ReturnType<typeof openSignInDatabase> =>
		openSignInDatabase(bindings.DB);
	const pqCrypto = createCloudflareSignInPqCrypto();
	const expectedDbIdentity = z.uuidv7().lowercase().parse(bindings.SIGN_IN_DB_IDENTITY);
	const platform = {
		...createWebSignInCapabilities(),
		runAtomically: createD1AtomicRunner(openFreshPrimaryDatabase),
		log: logObservation,
	};
	const signingKeys = createSignInSigningKeyCustody({
		platform,
		openFreshPrimaryDatabase,
		expectedDbIdentity,
		pqCrypto,
		slots: readSlotInputs(bindings),
	});
	return {
		signingKeys,
		pqCrypto,
		platform,
		openFreshPrimaryDatabase,
		recoveryOperatorPublicKeys: recoveryOperatorKeysSchema.parse(
			JSON.parse(bindings.SIGN_IN_RECOVERY_OPERATOR_PUBLIC_KEYS),
		),
		reSign: (options) =>
			resignWithRecoveryBindings(
				{
					configuration: signInConfigurationSchema.parse(
						JSON.parse(bindings.SIGN_IN_CONFIGURATION),
					),
					openDatabase: openFreshPrimaryDatabase,
					signingKeys,
					pqCrypto,
					platform: {
						...platform,
						centralClient: createCentralLinkClient({
							fetch: (request) => bindings.CENTRAL.fetch(request),
						}),
					},
				},
				options,
			),
	};
}

function logObservation(observation: SignInObservation): void {
	try {
		console.log(JSON.stringify(observation));
	} catch {
		// A failed host log sink cannot change the authentication decision.
	}
}
