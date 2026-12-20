import { z } from 'zod';

import type { ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import {
	webStepUpAcrSchema,
	type SignInConfiguration,
	type FirstPartyWebClientConfig,
} from '#sign-in-core/contracts/deployment-configuration';
import type { SignInClock } from '#sign-in-core/contracts/sign-in-platform';
import type { AccessTokenReleaseClaims } from '#sign-in-core/response-release/sign-in-response-release';
import type { SecondFactorConfirmation } from '#sign-in-core/second-factors/second-factor-step-up';
import type { SignInStore } from '#sign-in-core/storage/models/sign-in-store';

export const webAuthorizationQuerySchema = z.strictObject({
	client_id: z.string().min(1),
	response_type: z.literal('code'),
	redirect_uri: z.string(),
	resource: z.string(),
	scope: z.literal('web:session'),
	code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
	code_challenge_method: z.literal('S256'),
	state: z.string().min(1),
	min_auth_time: z.coerce.number().int().positive().optional(),
	max_age: z.coerce.number().int().nonnegative().optional(),
	acr_values: webStepUpAcrSchema.optional(),
});
export type WebAuthorizationQuery = z.infer<typeof webAuthorizationQuerySchema>;
import { webSessionFactorClaimsShape } from '#sign-in-core/contracts/web-session-factors';
export { webSessionFactorClaimsShape };
export const webSessionFactorClaimsSchema = z
	.object(webSessionFactorClaimsShape)
	.refine(
		(claims) =>
			(claims.second_factor_at === undefined) === (claims.second_factor_method === undefined),
	);
export function webSessionFactorClaims(
	confirmation: SecondFactorConfirmation,
): z.infer<typeof webSessionFactorClaimsSchema> {
	return confirmation.kind === 'unconfirmed'
		? {}
		: {
				second_factor_at: Math.floor(confirmation.at / 1000),
				second_factor_method:
					confirmation.method === 'passkey'
						? 'passkey'
						: confirmation.method === 'app'
							? 'totp'
							: 'backup-code',
			};
}
export type FirstPartyWebAuthorization =
	| { readonly kind: 'absent' }
	| { readonly kind: 'refused' }
	| {
			readonly kind: 'web';
			readonly client: FirstPartyWebClientConfig;
			readonly query: WebAuthorizationQuery;
			readonly authorization: string;
	  };

export function readFirstPartyWebAuthorization(
	value: string,
	configuration: Pick<SignInConfiguration, 'issuer' | 'firstPartyWebClients'>,
): FirstPartyWebAuthorization {
	const authorization = URL.parse(value);
	if (authorization === null) return { kind: 'refused' };
	const clients = configuration.firstPartyWebClients ?? [];
	const client = clients.find((candidate) =>
		authorization.searchParams.getAll('client_id').includes(candidate.clientId),
	);
	if (client === undefined) return { kind: 'absent' };
	const query = webAuthorizationQuerySchema.safeParse(
		Object.fromEntries(authorization.searchParams),
	);
	if (
		!query.success ||
		[...authorization.searchParams.keys()].some(
			(name) => authorization.searchParams.getAll(name).length !== 1,
		) ||
		authorization.origin !== configuration.issuer ||
		authorization.pathname !== '/api/auth/oauth2/authorize' ||
		authorization.username !== '' ||
		authorization.password !== '' ||
		authorization.hash !== '' ||
		query.data.redirect_uri !== new URL(client.callbackPath, client.origin).href ||
		query.data.resource !== client.audience ||
		(query.data.acr_values !== undefined &&
			!client.allowedAcrValues.includes(query.data.acr_values))
	)
		return { kind: 'refused' };
	return { kind: 'web', client, query: query.data, authorization: authorization.href };
}

export function webAuthorizationFactorSatisfied(props: {
	readonly query: Pick<WebAuthorizationQuery, 'min_auth_time' | 'max_age' | 'acr_values'>;
	readonly confirmation: SecondFactorConfirmation;
	readonly now: number;
}): boolean {
	if (
		props.query.min_auth_time === undefined &&
		props.query.max_age === undefined &&
		props.query.acr_values === undefined
	)
		return true;
	const factor = props.confirmation;
	return (
		factor.kind === 'confirmed' &&
		factor.at <= props.now &&
		(props.query.min_auth_time === undefined ||
			Math.floor(factor.at / 1000) >= props.query.min_auth_time) &&
		props.now - factor.at <= (props.query.max_age ?? 300) * 1000 &&
		(props.query.acr_values !== 'urn:switchboard:2fa:passkey' || factor.method === 'passkey')
	);
}

export async function recheckFirstPartyWebGrant(props: {
	readonly claims: AccessTokenReleaseClaims;
	readonly grant: ProviderRequestState['webSessionGrant'];
	readonly store: Pick<SignInStore, 'factors'>;
	readonly clock: SignInClock;
}): Promise<boolean> {
	const { grant, claims } = props;
	if (
		grant.kind !== 'web' ||
		grant.query.client_id !== claims.client_id ||
		grant.personId !== claims.sub ||
		grant.sessionId !== claims.sid
	)
		return false;
	const factors = requireStoredValue(
		await props.store.factors.readSession(grant.personId, grant.sessionId),
	);
	if (
		factors === null ||
		!webAuthorizationFactorSatisfied({
			query: grant.query,
			confirmation: factors.confirmation,
			now: props.clock.now(),
		})
	)
		return false;
	const signed = webSessionFactorClaimsSchema.safeParse(claims);
	const current = webSessionFactorClaims(factors.confirmation);
	return (
		signed.success &&
		signed.data.second_factor_at === current.second_factor_at &&
		signed.data.second_factor_method === current.second_factor_method
	);
}
