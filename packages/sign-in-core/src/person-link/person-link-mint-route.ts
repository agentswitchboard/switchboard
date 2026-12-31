import type { z } from 'zod';

import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	personLinkTokenRequestSchema,
	tuiGatewayLinkTokenRequestSchema,
	type PersonLinkTokenRequest,
	type TuiGatewayLinkTokenRequest,
} from '#sign-in-core/contracts/person-link-mint';
import type {
	PersonLinkClient,
	PersonLinkTokenClaims,
} from '#sign-in-core/contracts/person-link-token';
import type { SignInClock, SignInIdSource, Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import type { FleetPermission } from '#sign-in-core/organizations/fleet-permission';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import {
	decidePersonLinkClaims,
	type PersonLinkClaimsRefusal,
} from '#sign-in-core/organizations/person-link-claims';
import type { PersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import type { SignInStoreResult } from '#sign-in-core/storage/models/sign-in-database';
import {
	organizationIdSchema,
	type OrganizationId,
	type PersonId,
} from '#sign-in-core/storage/models/sign-in-store';

export type PersonLinkMintRefusalReason =
	| 'method-not-allowed'
	| 'upgrade-refused'
	| 'credential-ambiguous'
	| 'credential-missing'
	| 'origin-refused'
	| 'browser-context-refused'
	| 'content-type-refused'
	| 'request-too-large'
	| 'invalid-request'
	| 'session-required'
	| 'proof-refused'
	| 'organization-refused'
	| 'authorization-unavailable'
	| 'signing-unavailable'
	| 'central-link-unavailable';

export interface PersonLinkMintRefusal {
	readonly kind: 'refuse';
	readonly status: 400 | 401 | 403 | 405 | 413 | 415 | 503;
	readonly reason: PersonLinkMintRefusalReason;
}

/**
 * The decision's whole outcome: the caller may have a person-link token with these claims for
 * this organization, or the mint is refused. Signing comes after the organization's fleet-call
 * guard (person-link-guarded-mint.ts), never here.
 */
export type PersonLinkMintDecision =
	| {
			readonly kind: 'authorized';
			readonly organizationId: OrganizationId;
			readonly claims: PersonLinkTokenClaims;
			readonly request: PersonLinkTokenRequest | TuiGatewayLinkTokenRequest;
	  }
	| PersonLinkMintRefusal;

/** Who a credential names: the person and the live session it belongs to. */
export interface PersonLinkCaller {
	readonly personId: PersonId;
	/** The browser session, or the CLI login its token's `sid` names. */
	readonly sessionId: Uuid7;
	/** The proof key a CLI token is bound to. A browser session has none. */
	readonly dpopJkt?: string;
}
export type PersonLinkBrowserAuthentication =
	| {
			readonly kind: 'authenticated';
			readonly caller: PersonLinkCaller;
			readonly snapshot?: PersonFleetAuthorizationSnapshot;
	  }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };
/**
 * A verified person-fleet token also names the one organization it was issued for: its signed
 * `organization_id`. It mints for that organization and no other (F1).
 */
export type PersonLinkCliAuthentication =
	| {
			readonly kind: 'authenticated';
			readonly caller: PersonLinkCaller;
			readonly organizationId: OrganizationId;
	  }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };
export type PersonLinkSigning =
	| { readonly kind: 'signed'; readonly token: string }
	| { readonly kind: 'unavailable' };

/** Everything the decision reads from outside, injected: core holds no runtime. */
export interface PersonLinkMintPorts {
	/** The Better Auth session the cookie names, live and verified. */
	readonly authenticateBrowserSession: (
		organizationId: OrganizationId,
	) => Promise<PersonLinkBrowserAuthentication>;
	/** The person-fleet token and its DPoP proof over this POST (htm POST, htu this route's URL). */
	readonly authenticateCliCredential: (credential: {
		readonly accessToken: string;
		readonly proof: string;
	}) => Promise<PersonLinkCliAuthentication>;
	/** The live membership and fences of the named organization, read in one statement. */
	readonly readAuthorizationSnapshot: (
		caller: PersonLinkCaller,
		organizationId: OrganizationId,
	) => Promise<SignInStoreResult<PersonFleetAuthorizationSnapshot | null>>;
	/** The loaded role mapping, as the person-fleet issuance receives it. */
	readonly permissionsForRole: (role: string) => readonly FleetPermission[] | null;
	readonly clock: SignInClock;
	readonly ids: SignInIdSource;
}

export interface PersonLinkMintRequest {
	readonly method: string;
	/** Which mint route the path named. */
	readonly client: PersonLinkClient;
	/** The path's organization segment, not yet parsed. */
	readonly organizationSegment: string;
	readonly headers: Headers;
	/**
	 * Reads the body, bounded (person-link-mint-body.ts). The decision calls it at most once, and
	 * only after every method and header check has passed.
	 */
	readonly readBody: () => Promise<PersonLinkMintBody>;
}

type MintConfiguration = Pick<
	SignInConfiguration,
	'issuer' | 'centralWebLinkAudience' | 'centralCliLinkAudience' | 'accessTokenSeconds'
>;

/**
 * The web mint accepts only a same-origin browser session. CLI and TUI gateway mints require
 * a person-fleet credential and DPoP proof over their own path. Only the gateway accepts a
 * target machine. All three validate the body before authentication and the membership read.
 */
export async function decidePersonLinkMint(props: {
	readonly request: PersonLinkMintRequest;
	readonly configuration: MintConfiguration;
	readonly ports: PersonLinkMintPorts;
}): Promise<PersonLinkMintDecision> {
	const { request, configuration, ports } = props;
	const access = await authenticateLinkTarget(props);
	if (access.kind === 'refuse') return access;
	const { caller, organizationId, issuance } = access;
	const decision = decidePersonLinkClaims({
		issuance,
		...access.target,
		issuer: configuration.issuer,
		audience:
			request.client === 'web'
				? configuration.centralWebLinkAudience
				: configuration.centralCliLinkAudience,
		subject: caller.personId,
		sessionId: caller.sessionId,
		issuedAtSeconds: Math.floor(ports.clock.now() / 1000),
		tokenId: ports.ids.nextId(),
	});
	if (decision.kind === 'refused') return refusalForClaims(decision.reason);
	return { kind: 'authorized', organizationId, claims: decision.claims, request: access.body };
}

async function authenticateLinkTarget(props: Parameters<typeof decidePersonLinkMint>[0]): Promise<
	| PersonLinkMintRefusal
	| (AuthenticatedMint<PersonLinkTokenRequest> & {
			readonly target: { readonly client: 'web' | 'cli' };
	  })
	| (AuthenticatedMint<TuiGatewayLinkTokenRequest> & {
			readonly target: { readonly client: 'tui-gateway'; readonly targetMachineId: Uuid7 };
	  })
> {
	const { client } = props.request;
	if (client === 'tui-gateway') {
		const access = await authenticatePersonMint({
			...props,
			bodySchema: tuiGatewayLinkTokenRequestSchema,
		});
		if (access.kind === 'refuse') return access;
		return { ...access, target: { client, targetMachineId: access.body.targetMachineId } };
	}
	const access = await authenticatePersonMint({
		...props,
		bodySchema: personLinkTokenRequestSchema,
	});
	return access.kind === 'refuse' ? access : { ...access, target: { client } };
}

interface AuthenticatedMint<Body> {
	readonly kind: 'authenticated';
	readonly caller: PersonLinkCaller;
	readonly organizationId: OrganizationId;
	readonly body: Body;
	readonly issuance: Parameters<typeof decidePersonLinkClaims>[0]['issuance'];
}

/** Shared H3 request checks and F1 organization lock, before any caller may sign. */
export async function authenticatePersonMint<Body>(props: {
	readonly request: PersonLinkMintRequest;
	readonly configuration: Pick<MintConfiguration, 'issuer' | 'accessTokenSeconds'>;
	readonly ports: PersonLinkMintPorts;
	readonly bodySchema: z.ZodType<Body>;
}): Promise<PersonLinkMintRefusal | AuthenticatedMint<Body>> {
	const { request, configuration, ports } = props;
	if (request.method !== 'POST') return personLinkMintRefusal(405, 'method-not-allowed');
	if (request.headers.has('upgrade')) return personLinkMintRefusal(403, 'upgrade-refused');
	const shape =
		request.client === 'web'
			? webRequestShape(request.headers, configuration.issuer)
			: cliRequestShape(request.headers);
	if (shape.kind === 'refuse') return shape;
	if (!isJsonContentType(request.headers.get('content-type')))
		return personLinkMintRefusal(415, 'content-type-refused');
	const read = await request.readBody();
	if (read.kind === 'too-large') return personLinkMintRefusal(413, 'request-too-large');
	if (read.kind === 'not-json') return personLinkMintRefusal(400, 'invalid-request');
	const body = props.bodySchema.safeParse(read.value);
	if (!body.success) return personLinkMintRefusal(400, 'invalid-request');
	const organization = organizationIdSchema.safeParse(request.organizationSegment);
	if (!organization.success) return personLinkMintRefusal(403, 'organization-refused');
	const organizationId = organization.data;
	const startedAt = ports.clock.now();
	const authentication:
		| Extract<PersonLinkBrowserAuthentication, { kind: 'authenticated' }>
		| PersonLinkMintRefusal =
		shape.kind === 'browser'
			? await authenticateBrowser(ports, organizationId)
			: await authenticateCli(ports, shape.credential, organizationId);
	if (authentication.kind === 'refuse') return authentication;
	const { caller } = authentication;
	// S is sampled before the read is dispatched, as the person-fleet issuance requires.
	const captured = authentication.snapshot;
	const snapshotAt = captured ? startedAt : ports.clock.now();
	const snapshot = captured
		? { kind: 'available' as const, value: captured }
		: await ports.readAuthorizationSnapshot(caller, organizationId);
	if (snapshot.kind === 'store-unavailable')
		return personLinkMintRefusal(503, 'authorization-unavailable');

	return {
		kind: 'authenticated',
		caller,
		organizationId,
		body: body.data,
		issuance: {
			snapshot: snapshot.value,
			snapshotAt,
			tokenLifetimeMilliseconds: configuration.accessTokenSeconds * 1000,
			loadedPolicyDigest: fleetPermissionPolicyDigest,
			permissionsForRole: ports.permissionsForRole,
		},
	};
}
type RequestShape =
	| { readonly kind: 'browser' }
	| {
			readonly kind: 'cli';
			readonly credential: { readonly accessToken: string; readonly proof: string };
	  }
	| PersonLinkMintRefusal;

/**
 * H3, the web mint: the issuer's own pages, by cookie only. A CLI credential is refused; the
 * Origin is exactly one value, the issuer's; a browser that names the fetch's site names
 * `same-origin`.
 */
function webRequestShape(headers: Headers, issuer: string): RequestShape {
	if (headers.has('authorization') || headers.has('dpop'))
		return personLinkMintRefusal(401, 'credential-ambiguous');
	// Repeated Origin headers read back joined, so anything but the one exact value is refused.
	if (headers.get('origin') !== new URL(issuer).origin)
		return personLinkMintRefusal(403, 'origin-refused');
	const site = headers.get('sec-fetch-site');
	if (site !== null && site !== 'same-origin') return personLinkMintRefusal(403, 'origin-refused');
	if (!headers.has('cookie')) return personLinkMintRefusal(401, 'credential-missing');
	return { kind: 'browser' };
}

/**
 * H3, the CLI mint: no browser context and no cookie. A browser always sends Origin or a
 * `Sec-Fetch-*` header on a cross-site POST, so Origin and every `Sec-Fetch-*` header, whatever
 * its case, is refused.
 */
function cliRequestShape(headers: Headers): RequestShape {
	if (headers.has('cookie')) return personLinkMintRefusal(401, 'credential-ambiguous');
	if (headers.has('origin') || hasFetchMetadata(headers))
		return personLinkMintRefusal(403, 'browser-context-refused');
	const accessToken = /^DPoP ([^\s,]+)$/u.exec(headers.get('authorization') ?? '')?.[1];
	const proof = headers.get('dpop');
	if (accessToken === undefined || proof === null || proof.includes(','))
		return personLinkMintRefusal(401, 'proof-refused');
	return { kind: 'cli', credential: { accessToken, proof } };
}

/** Whether any `Sec-Fetch-*` header is present; `Headers` iterates names lowercased. */
export function hasFetchMetadata(headers: Headers): boolean {
	for (const [name] of headers) if (name.startsWith('sec-fetch-')) return true;
	return false;
}

/**
 * `application/json`, alone or with well-formed `key=value` parameters (RFC 9110 tokens, or a
 * quoted value): nothing a form or a simple request sends. A comma is never part of one media
 * type, and repeated `Content-Type` headers read back comma-joined, so any comma is refused.
 */
const jsonContentTypePattern =
	/^application\/json(?:[ \t]*;[ \t]*[!#$%&'*+.^`|~\w-]+=(?:[!#$%&'*+.^`|~\w-]+|"[^"\\,]*"))*$/iu;
export function isJsonContentType(value: string | null): boolean {
	return value !== null && jsonContentTypePattern.test(value.trim());
}

async function authenticateBrowser(
	ports: PersonLinkMintPorts,
	organizationId: OrganizationId,
): Promise<
	Extract<PersonLinkBrowserAuthentication, { kind: 'authenticated' }> | PersonLinkMintRefusal
> {
	const session = await ports.authenticateBrowserSession(organizationId);
	if (session.kind === 'refused') return personLinkMintRefusal(401, 'session-required');
	if (session.kind === 'unavailable')
		return personLinkMintRefusal(503, 'authorization-unavailable');
	return session;
}

async function authenticateCli(
	ports: PersonLinkMintPorts,
	credential: { readonly accessToken: string; readonly proof: string },
	organizationId: OrganizationId,
): Promise<
	{ readonly kind: 'authenticated'; readonly caller: PersonLinkCaller } | PersonLinkMintRefusal
> {
	const authenticated = await ports.authenticateCliCredential(credential);
	if (authenticated.kind === 'refused') return personLinkMintRefusal(401, 'proof-refused');
	if (authenticated.kind === 'unavailable')
		return personLinkMintRefusal(503, 'authorization-unavailable');
	// F1: a CLI token mints only for the organization it was issued for, whatever else the person
	// may join. Refused here, nothing is read, guarded or signed.
	if (authenticated.organizationId !== organizationId)
		return personLinkMintRefusal(403, 'organization-refused');
	return { kind: 'authenticated', caller: authenticated.caller };
}

/** A live session that ended is 401; every missing authority is the same silent 403. */
export function refusalForClaims(reason: PersonLinkClaimsRefusal): PersonLinkMintRefusal {
	switch (reason) {
		case 'no-session':
		case 'session-expired':
			return personLinkMintRefusal(401, 'session-required');
		case 'no-organization':
		case 'no-membership':
		case 'subject-missing':
		case 'subject-inactive':
		case 'organization-fence-missing':
		case 'organization-inactive':
			return personLinkMintRefusal(403, 'organization-refused');
		case 'policy-mismatch':
		case 'unknown-role':
		case 'invalid-window':
		case 'invalid-claims':
			return personLinkMintRefusal(503, 'authorization-unavailable');
		default:
			return reason satisfies never;
	}
}

/** A refusal of one person-link mint, with the status the route answers. */
export function personLinkMintRefusal(
	status: PersonLinkMintRefusal['status'],
	reason: PersonLinkMintRefusalReason,
): PersonLinkMintRefusal {
	return { kind: 'refuse', status, reason };
}
