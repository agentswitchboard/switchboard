import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { z } from 'zod';

import { workspaceResourcePorts } from '#sign-in-core/better-auth/store-result-adapters';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { SignInClock, SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import {
	buildValidatedAkpJwks,
	createSignInSigningKeyCustody,
	createSwitchboardTokenSigner,
	mlDsa65Algorithm,
	signInAccessTokenType,
	type SignInAkpJwksDocument,
	type SignInPqCrypto,
	type SignInSlotInputs,
	type SignInSigningKeyCustody,
	type SwitchboardTokenSigner,
	type SigningAudiences,
} from '#sign-in-core/signing-keys/index';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import type { SignInStore } from '#sign-in-core/storage/models/sign-in-store';

export interface SignInSigningServices {
	readonly signingKeys: SignInSigningKeyCustody;
	readonly tokenSigner: SwitchboardTokenSigner;
	readonly isWorkspaceResourceAudience: SigningAudiences['isWorkspaceResourceAudience'];
	readonly pqCrypto: SignInPqCrypto;
	readonly slots: SignInSlotInputs;
	readonly openFreshPrimaryDatabase: SignInDatabaseFactory;
}
export function createSignInSigningServices(input: {
	configuration: SignInConfiguration;
	openDatabase: SignInDatabaseFactory;
	openFreshPrimaryDatabase: SignInDatabaseFactory;
	platform: SignInPlatform;
	store: SignInStore;
	expectedDbIdentity: string;
	pqCrypto: SignInPqCrypto;
	slots: SignInSlotInputs;
}): SignInSigningServices {
	const { configuration, platform, pqCrypto, slots } = input;
	const resources = workspaceResourcePorts(input.store);
	const isWorkspaceResourceAudience = async (aud: string): Promise<boolean> =>
		(await resources.read(aud)) !== null;
	const signingKeys = createSignInSigningKeyCustody(input);
	const tokenSigner = createSwitchboardTokenSigner({
		custody: signingKeys,
		platform,
		pqCrypto,
		audiences: { ...configuration, isWorkspaceResourceAudience },
	});
	return {
		signingKeys,
		tokenSigner,
		isWorkspaceResourceAudience,
		pqCrypto,
		slots,
		openFreshPrimaryDatabase: input.openFreshPrimaryDatabase,
	};
}

export async function signProfileToken(
	signer: SwitchboardTokenSigner,
	profile: string,
	claims: unknown,
): Promise<string> {
	const result = await signer.signToken({ profile, claims });
	if (!result.ok) throw new APIError('SERVICE_UNAVAILABLE', { message: result.reason });
	return result.token;
}
interface JwtPluginProps {
	configuration: SignInConfiguration;
	custody: SignInSigningKeyCustody;
	signer: SwitchboardTokenSigner;
	clock: SignInClock;
	isWorkspaceResourceAudience: SigningAudiences['isWorkspaceResourceAudience'];
}
async function profileForAudience(props: JwtPluginProps, aud: string): Promise<string> {
	const { configuration } = props;
	if (aud === configuration.centralAdminAudience) return 'person-fleet';
	if (aud === configuration.managementAudience) return 'management-access';
	if (configuration.firstPartyWebClients?.some((client) => client.audience === aud))
		return 'web-session';
	if (aud === configuration.machineLogin?.machineAudience) return 'machine-access';
	if (await props.isWorkspaceResourceAudience(aud)) return 'agent-access';
	throw new APIError('BAD_REQUEST', { message: 'invalid-target' });
}
const providerClaims = z.looseObject({ aud: z.string().min(1), iat: z.int(), exp: z.int() });
const headerSchema = z.strictObject({ typ: z.literal(signInAccessTokenType) });
interface SwitchboardJwtPlugin {
	readonly id: 'jwt';
	readonly options: {
		jwt: {
			issuer: string;
			sign: (
				payload: unknown,
				header: unknown,
				signingConfig?: { signingKeyId?: unknown; signingAlgorithm?: unknown },
			) => Promise<string>;
		};
		jwks: { keyPairConfig: { alg: typeof mlDsa65Algorithm } };
	};
	readonly endpoints: {
		getJwks: ReturnType<
			typeof createAuthEndpoint<'/jwks', { method: 'GET' }, SignInAkpJwksDocument>
		>;
	};
}
export function createSwitchboardJwtPlugin(props: JwtPluginProps): SwitchboardJwtPlugin {
	async function sign(
		payload: unknown,
		header: unknown,
		signingConfig?: { signingKeyId?: unknown; signingAlgorithm?: unknown },
	): Promise<string> {
		if (
			signingConfig?.signingKeyId !== undefined ||
			signingConfig?.signingAlgorithm !== undefined ||
			!headerSchema.safeParse(header).success
		)
			throw new APIError('BAD_REQUEST', { message: 'callback-override-refused' });
		const raw = providerClaims.parse(payload);
		const duration = raw.exp - raw.iat;
		if (!Number.isSafeInteger(duration) || duration <= 0)
			throw new APIError('BAD_REQUEST', { message: 'invalid-duration' });
		const profile = await profileForAudience(props, raw.aud);
		const iat = Math.floor(props.clock.now() / 1000);
		const claims = Object.fromEntries(
			Object.entries(raw).filter(([, value]) => value !== undefined),
		);
		return signProfileToken(props.signer, profile, { ...claims, iat, exp: iat + duration });
	}
	return {
		id: 'jwt',
		options: {
			jwt: { issuer: props.configuration.issuer, sign },
			jwks: { keyPairConfig: { alg: mlDsa65Algorithm } },
		},
		endpoints: {
			getJwks: createAuthEndpoint('/jwks', { method: 'GET' }, async (ctx) => {
				const result = await buildValidatedAkpJwks(props.custody);
				if (!result.ok) {
					ctx.setHeader('cache-control', 'no-store');
					throw new APIError(
						'SERVICE_UNAVAILABLE',
						{ message: 'signing-keys-unavailable' },
						{ 'cache-control': 'no-store' },
					);
				}
				ctx.setHeader('cache-control', result.cacheControl);
				return ctx.json(result.document);
			}),
		},
	} satisfies SwitchboardJwtPlugin satisfies BetterAuthPlugin;
}
