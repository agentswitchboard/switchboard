import {
	personFleetTokenProfile,
	personLinkTokenPath,
	signPersonLinkTokenProof,
	signTokenEndpointProof,
	type PersonProofKey,
	type SignInCrypto,
	type Uuid7,
} from '@agent-collaboration/sign-in-core';
import type { JsonPostAnswer, PostJson } from '@agent-collaboration/sign-in-owner-cli';
import { calculateJwkThumbprint, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

/** One Mac signed in on the command line: its own network address, proof key and credentials. */
export interface CliMac {
	readonly address: string;
	readonly key: PersonProofKey;
	readonly personId: string;
	/** The `sid` of its access tokens. */
	readonly loginId: string;
	readonly organizationId: string;
	readonly accessToken: string;
	readonly refreshToken: string;
}

export interface CliAnswer {
	readonly status: number;
	readonly retryAfter: string | null;
	readonly body: unknown;
}

/** `minted`, or a refusal's status and reason; never the token itself. */
export type LinkMintAnswer = string;

export const retryableCliAnswer: CliAnswer = {
	status: 503,
	retryAfter: '5',
	body: { error: 'temporarily_unavailable' },
};

/** Reads an answer, and requires `no-store` on credentials and on a fault to be retried (R3). */
export async function readCliAnswer(response: Response): Promise<CliAnswer> {
	const cacheControl = response.headers.get('cache-control');
	if (response.status !== 400 && cacheControl?.includes('no-store') !== true)
		throw new Error(`A ${response.status} answer may be cached: ${String(cacheControl)}`);
	const text = await response.text();
	return {
		status: response.status,
		retryAfter: response.headers.get('retry-after'),
		body: text === '' ? null : z.unknown().parse(JSON.parse(text)),
	};
}

export function refusedCliAnswer(
	error: 'invalid_grant' | 'invalid_dpop_proof' | 'invalid_target',
): CliAnswer {
	return { status: 400, retryAfter: null, body: { error } };
}

const issuedCredentialsSchema = z.strictObject({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	expires_in: z.number().int(),
	expires_at: z.number().int(),
	token_type: z.literal('DPoP'),
	scope: z.literal('fleet:admin offline_access'),
});
const accessClaimsSchema = z.object({
	token_profile: z.literal(personFleetTokenProfile),
	sub: z.uuidv7(),
	sid: z.uuidv7(),
	organization_id: z.uuidv7(),
	iat: z.number().int(),
	exp: z.number().int(),
	session_expires_at_ms: z.number().int(),
	second_factor_at: z.number().int().optional(),
	cnf: z.object({ jkt: z.string() }),
});
export type CliAccessClaims = z.infer<typeof accessClaimsSchema>;

export interface CliCredentials {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly claims: CliAccessClaims;
}

/** The longest a person's access token may live, whatever its login's own lifetime. */
const personAccessTokenMaximumSeconds = 300;

/** The CLI's own requests over whichever sign-in host `send` reaches. */
export interface PersonCliClient {
	readonly token: (
		mac: Pick<CliMac, 'address' | 'key'>,
		grant: Readonly<Record<string, string>>,
	) => Promise<CliAnswer>;
	readonly refresh: (
		mac: Pick<CliMac, 'address' | 'key'>,
		refreshToken: string,
	) => Promise<CliAnswer>;
	/** Signs the person out of one Mac. */
	readonly revoke: (address: string, refreshToken: string) => Promise<CliAnswer>;
	readonly mintLink: (
		mac: Pick<CliMac, 'address' | 'key'>,
		request: {
			readonly accessToken: string;
			readonly organizationId: string;
			readonly surface: 'cli' | 'tui-gateway';
		},
	) => Promise<LinkMintAnswer>;
	/** Checks an issued answer's signature, lifetime and key; throws on anything else. */
	readonly readCredentials: (
		answer: CliAnswer,
		key: PersonProofKey,
		signingKeys: JWTVerifyGetKey,
	) => Promise<CliCredentials>;
}

export function createPersonCliClient(props: {
	readonly issuer: string;
	readonly clientId: string;
	readonly audience: string;
	readonly crypto: SignInCrypto;
	readonly nextId: () => Uuid7;
	readonly now: () => number;
	readonly send: (address: string, pathname: string, init: RequestInit) => Promise<Response>;
	/** The CLI's own mint transport: `fetch` would mark the request as a browser's. */
	readonly postJson: (
		address: string,
		pathname: string,
		init: Parameters<PostJson>[1],
	) => Promise<JsonPostAnswer>;
}): PersonCliClient {
	const tokenPath = '/api/auth/oauth2/token';
	const issuedAtSeconds = (): number => Math.floor(props.now() / 1000);

	async function postForm(
		address: string,
		pathname: string,
		fields: Readonly<Record<string, string>>,
		headers: Readonly<Record<string, string>> = {},
	): Promise<CliAnswer> {
		return readCliAnswer(
			await props.send(address, pathname, {
				method: 'POST',
				headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams(fields).toString(),
			}),
		);
	}

	async function token(
		mac: Pick<CliMac, 'address' | 'key'>,
		grant: Readonly<Record<string, string>>,
	): Promise<CliAnswer> {
		const dpop = await signTokenEndpointProof(props.crypto, {
			key: mac.key,
			htu: props.issuer + tokenPath,
			requestId: props.nextId(),
			issuedAtSeconds: issuedAtSeconds(),
		});
		return postForm(
			mac.address,
			tokenPath,
			{ client_id: props.clientId, resource: props.audience, ...grant },
			{ dpop },
		);
	}

	return {
		token,
		refresh: (mac, refreshToken) =>
			token(mac, { grant_type: 'refresh_token', refresh_token: refreshToken }),
		revoke: (address, refreshToken) =>
			postForm(address, '/api/auth/oauth2/revoke', {
				client_id: props.clientId,
				token: refreshToken,
			}),
		async mintLink(mac, request) {
			const pathname = personLinkTokenPath({
				organizationId: request.organizationId,
				client: request.surface,
			});
			const answer = await props.postJson(mac.address, pathname, {
				headers: {
					authorization: `DPoP ${request.accessToken}`,
					dpop: await signPersonLinkTokenProof(props.crypto, {
						key: mac.key,
						htu: props.issuer + pathname,
						jti: props.nextId(),
						issuedAtSeconds: issuedAtSeconds(),
						accessToken: request.accessToken,
					}),
					'content-type': 'application/json',
				},
				body: JSON.stringify(request.surface === 'cli' ? {} : { targetMachineId: props.nextId() }),
			});
			const refusal = z.object({ error: z.string() }).safeParse(answer.body);
			return answer.status === 200
				? 'minted'
				: `${answer.status} ${refusal.success ? refusal.data.error : 'unreadable'}`;
		},
		async readCredentials(answer, key, signingKeys) {
			if (answer.status !== 200)
				throw new Error(`No credentials: ${answer.status} ${JSON.stringify(answer.body)}`);
			const issued = issuedCredentialsSchema.parse(answer.body);
			const { payload } = await jwtVerify(issued.access_token, signingKeys, {
				issuer: props.issuer,
				audience: props.audience,
				typ: 'at+jwt',
				algorithms: ['EdDSA'],
				currentDate: new Date(props.now()),
			});
			const claims = accessClaimsSchema.parse(payload);
			const lifetime = claims.exp - claims.iat;
			if (lifetime <= 0 || lifetime > personAccessTokenMaximumSeconds)
				throw new Error(`Person access token lives ${lifetime} seconds`);
			if (claims.iat !== issuedAtSeconds() || issued.expires_in !== lifetime)
				throw new Error('Person access token was not issued now for its stated lifetime');
			if (claims.cnf.jkt !== (await calculateJwkThumbprint(key.publicJwk, 'sha256')))
				throw new Error('Person access token is bound to another key');
			return {
				accessToken: issued.access_token,
				refreshToken: issued.refresh_token,
				claims,
			};
		},
	};
}
