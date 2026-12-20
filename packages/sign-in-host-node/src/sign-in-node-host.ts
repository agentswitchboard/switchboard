import { isAbsolute } from 'node:path';
import type { Writable } from 'node:stream';

import {
	createSignInStore,
	createSignInSigningKeyCustody,
	type SignInSlotInputs,
	signInKekSlotSchema,
	recoveryOperatorKeysSchema,
	type CustodyOutcome,
	createCentralLinkClient,
	createMachineLoginDecisionsClient,
	isLoopbackListenHost,
	isProductionSignInIssuer,
	isStagingVerificationLoopbackIssuer,
	isStagingVerificationTailnetIssuer,
	parseStagingVerificationSecret,
	runAuthorizationRevisionBackfill,
	signInConfigurationSchema,
	type SignInClock,
	type SignInDeadlines,
	type SignInObservation,
} from '@agent-collaboration/sign-in-core';
import {
	createSignInHttpHandler,
	createSignInSigningServices,
	createSignInSigningKeyAdmin,
	dispatchSigningRecovery,
	createOrganizationKeyChangeResign,
	type SignInSigningKeyAdmin,
	type SigningRecoveryBootstrap,
	createSignInManagementBinding,
	createVaultAdminOperatorTokenIssuer,
	type VaultAdminOperatorTokenIssuer,
	type SignInHttpConfiguration,
	type VaultOAuthCallbackClient,
	type ComposerProxyTarget,
} from '@agent-collaboration/sign-in-core/better-auth';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { z } from 'zod';

import { createCentralUnixTransport } from '#sign-in-host-node/central-unix-transport';
import { createComposerUnixTransport } from '#sign-in-host-node/composer-unix-transport';
import { createFixedWindowRequestLimiter } from '#sign-in-host-node/fixed-window-request-limiter';
import { createNodeSignInPqCrypto } from '#sign-in-host-node/pq-crypto-adapter';
import {
	openNodeSignInDatabase,
	type NodeSignInDatabase,
} from '#sign-in-host-node/sign-in-database';
import {
	startNodeSignInListener,
	type NodeSignInListener,
} from '#sign-in-host-node/sign-in-http-listener';
import { createNodeSignInLogging } from '#sign-in-host-node/sign-in-logging';
import {
	isPrivateSocketDirectory,
	pinPasskeyRelyingPartyId,
} from '#sign-in-host-node/sign-in-startup-guards';
import {
	isTailscaleServeClientAddressPolicy,
	trustedClientAddressSchema,
} from '#sign-in-host-node/trusted-client-address';
import { createNodeVaultOAuthUnixClient } from '#sign-in-host-node/vault-oauth-unix-client';
export const slotSettings = {
	keyWrapKekSlotA: signInKekSlotSchema.optional(),
	keyWrapKekSlotB: signInKekSlotSchema.optional(),
	recoveryOperatorPublicKeys: recoveryOperatorKeysSchema.optional(),
	keyWrapKeks: z
		.never({ error: 'Replace keyWrapKeks with keyWrapKekSlotA and keyWrapKekSlotB' })
		.optional(),
};
export function validSlots(settings: z.infer<typeof slotPair>): boolean {
	const { keyWrapKekSlotA: first, keyWrapKekSlotB: second } = settings;
	return first && second
		? first.kek_id !== second.kek_id && first.generation !== second.generation
		: Boolean(first ?? second);
}
const slotPair = z.object(slotSettings);
const providerCredentialsSchema = z.strictObject({
	clientId: z.string().min(1),
	clientSecret: z.string().min(1),
});
export const nodeSignInSettingsSchema = z
	.strictObject({
		dbIdentity: z.uuidv7().lowercase(),
		...slotSettings,
		stateDirectory: z.string().min(1),
		centralSocketPath: z
			.string()
			.min(1)
			.refine(isAbsolute, 'Central requires an absolute Unix socket path'),
		composerProxySocketPath: z
			.string()
			.min(1)
			.refine(isAbsolute, 'Composer requires an absolute Unix socket path')
			.optional(),
		vaultOAuthSocketPath: z
			.string()
			.min(1)
			.refine(isAbsolute, 'Vault OAuth requires an absolute Unix socket path')
			.optional(),
		hostname: z.string().min(1).default('127.0.0.1'),
		port: z.number().int().min(0).max(65535),
		configuration: signInConfigurationSchema,
		secret: z.string().min(32),
		turnstileSecretKey: z.string().min(1).optional(),
		/** Tier-1 staging only: the separate secret the staging verification entry requires. */
		stagingVerificationSecret: z.string().optional(),
		google: providerCredentialsSchema,
		github: providerCredentialsSchema,
		clientAddress: trustedClientAddressSchema.default({ kind: 'socket-peer' }),
		otlpEndpoint: z.url().optional(),
	})
	.refine(validSlots, {
		message: 'Provide distinct keyWrapKekSlotA or keyWrapKekSlotB values',
		path: ['keyWrapKekSlotA'],
	})
	.superRefine((settings, context): void => {
		if (
			settings.configuration.turnstile.kind === 'disabled-for-staging' &&
			settings.turnstileSecretKey !== undefined
		)
			context.addIssue({
				code: 'custom',
				path: ['turnstileSecretKey'],
				message: 'Remove the Turnstile secret when Turnstile is disabled for staging',
			});
		if (!URL.canParse(settings.configuration.issuer)) return;
		const issuer = new URL(settings.configuration.issuer);
		if (isProductionSignInIssuer(issuer) && settings.stagingVerificationSecret !== undefined)
			context.addIssue({
				code: 'custom',
				path: ['stagingVerificationSecret'],
				message: 'Remove the staging verification secret from the production host',
			});
		if (settings.configuration.stagingVerificationEntry?.kind !== 'enabled') return;
		const tailnetIssuer = isStagingVerificationTailnetIssuer(issuer);
		const directLoopback =
			issuer.protocol === 'http:' && isStagingVerificationLoopbackIssuer(issuer);
		if (!directLoopback && !tailnetIssuer)
			context.addIssue({
				code: 'custom',
				path: ['configuration', 'stagingVerificationEntry'],
				message:
					'The Node staging verification entry requires direct HTTP loopback or HTTPS Tailscale Serve',
			});
		if (tailnetIssuer && !isTailscaleServeClientAddressPolicy(settings.clientAddress))
			context.addIssue({
				code: 'custom',
				path: ['clientAddress'],
				message:
					'The tailnet staging verification entry requires a trusted loopback X-Forwarded-For proxy',
			});
		if (!isLoopbackListenHost(settings.hostname))
			context.addIssue({
				code: 'custom',
				path: ['hostname'],
				message: 'The staging verification entry listens on a loopback host only',
			});
	});
export type NodeSignInSettings = z.infer<typeof nodeSignInSettingsSchema>;

function refuseLegacySlots(input: unknown): void {
	if (input && typeof input === 'object' && 'keyWrapKeks' in input)
		throw new Error('Replace keyWrapKeks with slotA and slotB');
}
function readSigningSlots(input: unknown): SignInSlotInputs {
	refuseLegacySlots(input);
	return z
		.strictObject({ slotA: z.unknown().optional(), slotB: z.unknown().optional() })
		.parse(input);
}

export interface NodeSignInRecoveryBootstrap {
	readonly dispatch: (call: Parameters<typeof dispatchSigningRecovery>[1]) => Promise<unknown>;
	readonly close: () => void;
}

/** Opens only the custody store. Authentication and slot inspection remain available without the HTTP host. */
export async function openNodeSignInRecoveryBootstrap(props: {
	readonly stateDirectory: string;
	readonly dbIdentity: string;
	readonly recoveryOperatorPublicKeys: unknown;
	readonly slots: SignInSlotInputs;
	readonly clock?: SignInClock;
	readonly log?: (observation: SignInObservation) => void;
	readonly reSign?: SigningRecoveryBootstrap['reSign'];
}): Promise<NodeSignInRecoveryBootstrap> {
	refuseLegacySlots(props);
	const slots = readSigningSlots(props.slots);
	const expectedDbIdentity = z.uuidv7().lowercase().parse(props.dbIdentity);
	const recoveryOperatorPublicKeys = recoveryOperatorKeysSchema.parse(
		props.recoveryOperatorPublicKeys,
	);
	const pqCrypto = createNodeSignInPqCrypto();
	const capabilities = createWebSignInCapabilities(props.clock);
	const opened = await openNodeSignInDatabase({
		stateDirectory: z.string().min(1).parse(props.stateDirectory),
	});
	if (opened.kind !== 'available') throw new Error('Signing recovery database unavailable');
	const { openDatabase: openFreshPrimaryDatabase, runAtomically, close } = opened.database;
	try {
		const platform = { ...capabilities, runAtomically, log: props.log ?? (() => undefined) };
		const signingKeys = createSignInSigningKeyCustody({
			slots,
			platform,
			pqCrypto,
			expectedDbIdentity,
			openFreshPrimaryDatabase,
		});
		const config: SigningRecoveryBootstrap = {
			openFreshPrimaryDatabase,
			platform,
			signingKeys,
			pqCrypto,
			recoveryOperatorPublicKeys,
			reSign:
				props.reSign ??
				(async () => {
					throw new Error('Organization reconciliation is not configured');
				}),
		};
		return { dispatch: (call) => dispatchSigningRecovery(config, call), close };
	} catch (error) {
		close();
		throw error;
	}
}

export interface NodeSignInHost extends NodeSignInListener {
	readonly signingKeyAdmin: Pick<SignInSigningKeyAdmin, 'initializeEmptyStore' | 'status'>;
	readonly signingKeyRecovery: (
		call: Parameters<typeof dispatchSigningRecovery>[1],
	) => Promise<unknown>;
	readonly reloadSigningSlots: (input: unknown) => void;
	readonly operatorTokenIssuer: VaultAdminOperatorTokenIssuer;
	readonly management: ReturnType<typeof createSignInManagementBinding>;
	readonly configuration: SignInHttpConfiguration;
}
export type StartNodeSignInHostResult =
	| { readonly kind: 'started'; readonly host: NodeSignInHost }
	| {
			readonly kind: 'unavailable';
			readonly reason:
				| 'invalid-configuration'
				| 'database-error'
				| 'listener-error'
				| 'central-socket-directory-refused'
				| 'composer-proxy-socket-directory-refused'
				| 'vault-oauth-socket-directory-refused'
				| 'passkey-relying-party-changed';
	  };

export function createNodeSignInConfiguration(props: {
	readonly settings: NodeSignInSettings;
	readonly database: NodeSignInDatabase;
	readonly clock?: SignInClock;
	/** Controlled tests fire deadlines themselves; production uses the runtime timer. */
	readonly deadlines?: SignInDeadlines;
	readonly log: (observation: SignInObservation) => void;
}): SignInHttpConfiguration {
	const capabilities = createWebSignInCapabilities(props.clock, props.deadlines);
	const central = createCentralUnixTransport(props.settings.centralSocketPath);
	const platform = {
		...capabilities,
		centralClient: createCentralLinkClient(central),
		requestLimiter: createFixedWindowRequestLimiter(capabilities.clock),
		runAtomically: props.database.runAtomically,
		log: props.log,
	};
	const store = createSignInStore({
		openDatabase: props.database.openDatabase,
		platform,
		ownerEmail: props.settings.configuration.ownerEmail,
	});
	return {
		...createSignInSigningServices({
			configuration: props.settings.configuration,
			openDatabase: props.database.openDatabase,
			platform,
			store,
			expectedDbIdentity: props.settings.dbIdentity,
			openFreshPrimaryDatabase: props.database.openDatabase,
			slots: { slotA: props.settings.keyWrapKekSlotA, slotB: props.settings.keyWrapKekSlotB },
			pqCrypto: createNodeSignInPqCrypto(),
		}),
		openDatabase: props.database.openDatabase,
		machineLoginDecisions: createMachineLoginDecisionsClient(central),
		platform,
		store,
		configuration: props.settings.configuration,
		secret: props.settings.secret,
		turnstileSecret:
			props.settings.turnstileSecretKey === undefined
				? { kind: 'missing' }
				: { kind: 'configured', secretKey: props.settings.turnstileSecretKey },
		stagingVerificationSecret: parseStagingVerificationSecret(
			props.settings.stagingVerificationSecret,
		),
		google: props.settings.google,
		github: props.settings.github,
	};
}

export async function startNodeSignInHost(props: {
	readonly settings: unknown;
	readonly clock?: SignInClock;
	readonly deadlines?: SignInDeadlines;
	readonly output?: Writable;
	readonly composerProxy?: ComposerProxyTarget;
	readonly vaultOAuthCallback?: VaultOAuthCallbackClient;
}): Promise<StartNodeSignInHostResult> {
	let parsed: ReturnType<typeof nodeSignInSettingsSchema.safeParse>;
	try {
		parsed = nodeSignInSettingsSchema.safeParse(props.settings);
	} catch {
		// The deployment schema's tool portal origin transform can throw while normalizing input.
		return { kind: 'unavailable', reason: 'invalid-configuration' };
	}
	if (!parsed.success) return { kind: 'unavailable', reason: 'invalid-configuration' };
	const settings = parsed.data;
	const endpoint = z
		.url()
		.optional()
		.safeParse(settings.otlpEndpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
	if (!endpoint.success) return { kind: 'unavailable', reason: 'invalid-configuration' };
	if (!(await isPrivateSocketDirectory(settings.centralSocketPath)))
		return { kind: 'unavailable', reason: 'central-socket-directory-refused' };
	if (
		settings.composerProxySocketPath !== undefined &&
		!(await isPrivateSocketDirectory(settings.composerProxySocketPath))
	)
		return { kind: 'unavailable', reason: 'composer-proxy-socket-directory-refused' };
	if (
		settings.vaultOAuthSocketPath !== undefined &&
		!(await isPrivateSocketDirectory(settings.vaultOAuthSocketPath))
	)
		return { kind: 'unavailable', reason: 'vault-oauth-socket-directory-refused' };
	try {
		if (!(await pinPasskeyRelyingPartyId(settings.stateDirectory, settings.configuration.issuer)))
			return { kind: 'unavailable', reason: 'passkey-relying-party-changed' };
	} catch {
		return { kind: 'unavailable', reason: 'database-error' };
	}
	const opened = await openNodeSignInDatabase({ stateDirectory: settings.stateDirectory });
	if (opened.kind === 'unavailable') return opened;
	const clock = props.clock ?? createWebSignInCapabilities().clock;
	const logging = createNodeSignInLogging({
		clock,
		output: props.output ?? process.stderr,
		endpoint: endpoint.data,
	});
	const configuration = createNodeSignInConfiguration({
		settings,
		database: opened.database,
		clock,
		...(props.deadlines === undefined ? {} : { deadlines: props.deadlines }),
		log: logging.log,
	});
	// Rows that predate the fence tables get their fences before the first request; if this
	// fails, fenced writes for those rows keep failing closed and the next start retries.
	await runAuthorizationRevisionBackfill({
		openDatabase: configuration.openDatabase,
		platform: configuration.platform,
	});
	// After-response drain hints are owned here, so close() waits for them before the database.
	const deferredWork = new Set<Promise<unknown>>();
	function deferAfterResponse(work: Promise<unknown>): void {
		const owned = work
			.catch((): void => undefined)
			.finally((): void => {
				deferredWork.delete(owned);
			});
		deferredWork.add(owned);
	}
	const composerProxy =
		props.composerProxy ??
		(settings.composerProxySocketPath === undefined
			? undefined
			: createComposerUnixTransport(settings.composerProxySocketPath));
	const localAdmin = createSignInSigningKeyAdmin(configuration);
	const started = await startNodeSignInListener({
		hostname: settings.hostname,
		port: settings.port,
		issuer: settings.configuration.issuer,
		clientAddress: settings.clientAddress,
		handle: createSignInHttpHandler(configuration, {
			deferAfterResponse,
			...(composerProxy === undefined ? {} : { composerProxy }),
			vaultOAuthCallback:
				props.vaultOAuthCallback ??
				(settings.vaultOAuthSocketPath === undefined
					? undefined
					: createNodeVaultOAuthUnixClient(settings.vaultOAuthSocketPath)),
		}),
		logging,
	});
	if (started.kind === 'unavailable') {
		opened.database.close();
		await logging.close();
		return started;
	}
	// No timers (owner, 9 and 12 Nov): each Fleet call's guard renews the stamp and drains a
	// revision hint lost to a crash or a lost ACK before the call goes out.
	let closing: Promise<void> | undefined;
	return {
		kind: 'started',
		host: {
			address: started.listener.address,
			configuration,
			operatorTokenIssuer: createVaultAdminOperatorTokenIssuer(configuration),
			management: createSignInManagementBinding(configuration),
			signingKeyAdmin: {
				initializeEmptyStore: (input) => localAdmin.initializeEmptyStore(input),
				status: () => localAdmin.status(),
			},
			signingKeyRecovery: (call) =>
				dispatchSigningRecovery(
					{
						...configuration,
						recoveryOperatorPublicKeys: settings.recoveryOperatorPublicKeys ?? [],
						reSign: createOrganizationKeyChangeResign(configuration),
					},
					call,
				),
			reloadSigningSlots(input) {
				const next = readSigningSlots(input);
				Object.assign(configuration.slots, { slotA: next.slotA, slotB: next.slotB });
			},
			close(): Promise<void> {
				closing ??= (async (): Promise<void> => {
					await started.listener.close();
					await Promise.all(deferredWork);
					opened.database.close();
					await logging.close();
				})();
				return closing;
			},
		},
	};
}

export function initializeNodeSignInSigningKeys(props: {
	settings: NodeSignInSettings;
	database: NodeSignInDatabase;
	opId: string;
	clock?: SignInClock;
	log?: (observation: SignInObservation) => void;
}): Promise<CustodyOutcome> {
	const configuration = createNodeSignInConfiguration({
		...props,
		log: props.log ?? ((event) => console.info(JSON.stringify(event))),
	});
	return createSignInSigningKeyAdmin(configuration).initializeEmptyStore({ opId: props.opId });
}
