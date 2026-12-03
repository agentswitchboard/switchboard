import {
	isStagingVerificationIssuer,
	type SignInConfiguration,
} from '#sign-in-core/contracts/deployment-configuration';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import {
	stagingVerificationBearerPattern,
	type StagingVerificationSecret,
} from '#sign-in-core/contracts/staging-verification-secret';
import { readPersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';

/** The one path the Tier-1 staging verification entry answers, and only where it is offered. */
export const stagingVerificationOwnerSessionPath = '/api/staging-verification/owner-session';

/**
 * Whether this deployment offers the entry. Every lock must hold: the configuration enables it on
 * a staging issuer (the schema's own check, asked again here), and the host's separate secret is
 * configured and is not the auth secret. Anything else is `not-offered`, and the path is an
 * ordinary unoffered route. The configured secret's digest is computed once, on first use.
 */
export type StagingVerificationOffering =
	| { readonly kind: 'not-offered' }
	| {
			readonly kind: 'offered';
			readonly issuerOrigin: string;
			readonly expectedSecretDigest: () => Promise<Uint8Array>;
	  };

export function stagingVerificationOffering(props: {
	readonly configuration: Pick<SignInConfiguration, 'issuer' | 'stagingVerificationEntry'>;
	readonly secret: StagingVerificationSecret | undefined;
	/** The host's `AUTH_SECRET`: one value must never serve as both. */
	readonly authSecret: string;
	readonly crypto: Pick<SignInCrypto, 'subtle'>;
}): StagingVerificationOffering {
	const { configuration, secret } = props;
	if (
		configuration.stagingVerificationEntry?.kind !== 'enabled' ||
		!isStagingVerificationIssuer(configuration.issuer) ||
		secret?.kind !== 'configured' ||
		secret.secret === props.authSecret
	)
		return { kind: 'not-offered' };
	let digest: Promise<Uint8Array> | undefined;
	return {
		kind: 'offered',
		issuerOrigin: configuration.issuer,
		expectedSecretDigest: (): Promise<Uint8Array> => {
			digest ??= sha256(props.crypto, secret.secret);
			return digest;
		},
	};
}

/**
 * Whether one request is for the offered entry: its path, on the configured issuer's own origin,
 * which is itself a staging issuer. A request that reached this host under another name (a custom
 * domain bound to the same Worker) is not, and meets the generic 404 like any unoffered route.
 */
export function isStagingVerificationRequest(
	request: Request,
	offering: StagingVerificationOffering,
): offering is Extract<StagingVerificationOffering, { kind: 'offered' }> {
	const requestUrl = new URL(request.url);
	const host = request.headers.get('host');
	return (
		offering.kind === 'offered' &&
		requestUrl.pathname === stagingVerificationOwnerSessionPath &&
		requestUrl.origin === offering.issuerOrigin &&
		isStagingVerificationIssuer(requestUrl.origin) &&
		!requestUrl.href.includes('#') &&
		(host === null || host === requestUrl.host)
	);
}

export type StagingVerificationRefusal =
	| { readonly kind: 'method-not-allowed' }
	| { readonly kind: 'upgrade-refused' }
	| { readonly kind: 'browser-context-refused' }
	| { readonly kind: 'credential-ambiguous' }
	| { readonly kind: 'credential-refused' }
	| { readonly kind: 'content-type-refused' }
	| { readonly kind: 'request-too-large' }
	| { readonly kind: 'invalid-request' };

export type StagingVerificationRequestDecision =
	| { readonly kind: 'admitted' }
	| { readonly kind: 'refused'; readonly refusal: StagingVerificationRefusal };

function refuse(refusal: StagingVerificationRefusal): StagingVerificationRequestDecision {
	return { kind: 'refused', refusal };
}

/** The only body the entry takes: a plain JSON object with no keys, not even `__proto__`. */
function isEmptyPlainObject(value: unknown): boolean {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) === Object.prototype &&
		// JSON has no symbol keys; an own `__proto__` key from JSON.parse is listed here.
		Object.keys(value).length === 0
	);
}

/**
 * Decides one request to the offered entry before any store or provider work: a non-browser
 * POST with no query and no cookie, the bearer secret, and the body `{}`. The credential is
 * checked before the body is read, so an unauthenticated caller's body is never parsed. A
 * duplicated `Authorization` or `Content-Type` arrives comma-joined, which neither grammar admits.
 */
export async function decideStagingVerificationRequest(props: {
	readonly request: Request;
	readonly expectedSecretDigest: () => Promise<Uint8Array>;
	readonly crypto: Pick<SignInCrypto, 'subtle'>;
}): Promise<StagingVerificationRequestDecision> {
	const { request } = props;
	if (request.method !== 'POST') return refuse({ kind: 'method-not-allowed' });
	if (request.headers.has('upgrade')) return refuse({ kind: 'upgrade-refused' });
	// Non-browser callers only: a browser always names its context, and a page must never reach this.
	if (
		request.headers.has('origin') ||
		[...request.headers.keys()].some((name) => name.toLowerCase().startsWith('sec-fetch-'))
	)
		return refuse({ kind: 'browser-context-refused' });
	// One credential only: a cookie beside the bearer secret would make the caller ambiguous.
	if (request.headers.has('cookie')) return refuse({ kind: 'credential-ambiguous' });
	// The entry takes no parameters: a query is refused before the credential is looked at.
	if (request.url.includes('?')) return refuse({ kind: 'invalid-request' });
	const presented = stagingVerificationBearerPattern.exec(
		request.headers.get('authorization') ?? '',
	)?.[1];
	if (
		presented === undefined ||
		!digestsMatch(await sha256(props.crypto, presented), await props.expectedSecretDigest())
	)
		return refuse({ kind: 'credential-refused' });
	if (request.headers.get('content-type') !== 'application/json')
		return refuse({ kind: 'content-type-refused' });
	const body = await readPersonLinkMintBody(request);
	if (body.kind === 'too-large') return refuse({ kind: 'request-too-large' });
	if (body.kind !== 'json' || !isEmptyPlainObject(body.value))
		return refuse({ kind: 'invalid-request' });
	return { kind: 'admitted' };
}

async function sha256(crypto: Pick<SignInCrypto, 'subtle'>, value: string): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

/**
 * Compares two SHA-256 digests without revealing where they differ: always 32 bytes, every byte,
 * no early exit. The core uses only the host's Web Crypto (R30), which has no timing-safe equal.
 */
function digestsMatch(presented: Uint8Array, expected: Uint8Array): boolean {
	let difference = presented.byteLength ^ expected.byteLength;
	for (let index = 0; index < expected.byteLength; index += 1)
		difference |= (presented[index] ?? 0) ^ (expected[index] ?? 0);
	return difference === 0;
}

const refusalAnswers = {
	'method-not-allowed': { status: 405, error: 'method-not-allowed' },
	'upgrade-refused': { status: 403, error: 'upgrade-refused' },
	'browser-context-refused': { status: 403, error: 'browser-context-refused' },
	'credential-ambiguous': { status: 401, error: 'credential-ambiguous' },
	'credential-refused': { status: 401, error: 'credential-refused' },
	'content-type-refused': { status: 415, error: 'content-type-refused' },
	'request-too-large': { status: 413, error: 'request-too-large' },
	'invalid-request': { status: 400, error: 'invalid-request' },
} as const satisfies Readonly<
	Record<StagingVerificationRefusal['kind'], { readonly status: number; readonly error: string }>
>;

/** A refusal of the offered entry: private to its caller, with no cookie and no body detail. */
export function stagingVerificationRefusalResponse(refusal: StagingVerificationRefusal): Response {
	const answer = refusalAnswers[refusal.kind];
	return Response.json(
		{ error: answer.error },
		{
			status: answer.status,
			headers: {
				...privateResponseHeaders,
				...(refusal.kind === 'method-not-allowed' ? { allow: 'POST' } : {}),
			},
		},
	);
}
