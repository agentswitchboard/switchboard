import { z } from 'zod';

import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import type {
	StagingVerificationSecret,
	StagingVerificationSecretValue,
} from '#sign-in-core/contracts/staging-verification-secret';
import { readPersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';

/** The one path the Tier-1 staging verification entry answers, and only where it is offered. */
export const stagingVerificationOwnerSessionPath = '/api/staging-verification/owner-session';

/**
 * Whether this deployment offers the entry. Both locks must hold: the configuration's own
 * `stagingVerificationEntry` (which the schema refuses outside loopback and `*.workers.dev`) and a
 * configured separate secret. Anything else is `not-offered`, and the path is an ordinary
 * unoffered route.
 */
export type StagingVerificationOffering =
	| { readonly kind: 'not-offered' }
	| { readonly kind: 'offered'; readonly secret: StagingVerificationSecretValue };

export function stagingVerificationOffering(props: {
	readonly entry: SignInConfiguration['stagingVerificationEntry'];
	readonly secret: StagingVerificationSecret | undefined;
}): StagingVerificationOffering {
	if (props.entry?.kind !== 'enabled' || props.secret?.kind !== 'configured')
		return { kind: 'not-offered' };
	return { kind: 'offered', secret: props.secret.secret };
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

/** The only body the entry takes: an empty JSON object. */
const stagingVerificationRequestBodySchema = z.strictObject({});

/**
 * Decides one request to the offered entry before any store or provider work: a non-browser
 * POST with no cookie, the bearer secret, and the body `{}`. The credential is checked before the
 * body is read, so an unauthenticated caller's body is never parsed.
 */
export async function decideStagingVerificationRequest(props: {
	readonly request: Request;
	readonly secret: StagingVerificationSecretValue;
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
	const presented = /^Bearer ([^\s]+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
	if (
		presented === undefined ||
		!(await secretsMatch({ presented, expected: props.secret, crypto: props.crypto }))
	)
		return refuse({ kind: 'credential-refused' });
	if (request.headers.get('content-type')?.trim().toLowerCase() !== 'application/json')
		return refuse({ kind: 'content-type-refused' });
	const body = await readPersonLinkMintBody(request);
	if (body.kind === 'too-large') return refuse({ kind: 'request-too-large' });
	if (body.kind !== 'json' || !stagingVerificationRequestBodySchema.safeParse(body.value).success)
		return refuse({ kind: 'invalid-request' });
	return { kind: 'admitted' };
}

/**
 * Compares the presented secret with the configured one without revealing where they differ or
 * how long either is: both are hashed to 32 bytes first, then every byte is compared.
 */
async function secretsMatch(props: {
	readonly presented: string;
	readonly expected: StagingVerificationSecretValue;
	readonly crypto: Pick<SignInCrypto, 'subtle'>;
}): Promise<boolean> {
	const encoder = new TextEncoder();
	const [presentedDigest, expectedDigest] = await Promise.all([
		props.crypto.subtle.digest('SHA-256', encoder.encode(props.presented)),
		props.crypto.subtle.digest('SHA-256', encoder.encode(props.expected)),
	]);
	const presentedBytes = new Uint8Array(presentedDigest);
	const expectedBytes = new Uint8Array(expectedDigest);
	let difference = presentedBytes.byteLength ^ expectedBytes.byteLength;
	for (let index = 0; index < expectedBytes.byteLength; index += 1)
		difference |= (presentedBytes[index] ?? 0) ^ (expectedBytes[index] ?? 0);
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
