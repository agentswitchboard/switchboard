import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	personLinkTokenRequestSchema,
	type PersonLinkTokenRequest,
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
	| 'invalid-request'
	| 'session-required'
	| 'proof-refused'
	| 'organization-refused'
	| 'authorization-unavailable'
	| 'signing-unavailable'
	| 'central-link-unavailable';

export interface PersonLinkMintRefusal {
	readonly kind: 'refuse';
	readonly status: 400 | 401 | 403 | 405 | 415 | 503;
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
			readonly request: PersonLinkTokenRequest;
	  }
	| PersonLinkMintRefusal;

/** Who a credential names: the person and the live session it belongs to. */
export interface PersonLinkCaller {
	readonly personId: PersonId;
	readonly sessionId: Uuid7;
}
export type PersonLinkBrowserAuthentication =
	| { readonly kind: 'authenticated'; readonly caller: PersonLinkCaller }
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
	readonly authenticateBrowserSession: () => Promise<PersonLinkBrowserAuthentication>;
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
	/** The request body parsed as JSON, or `undefined` when it is not JSON at all. */
	readonly body: unknown;
}

type MintConfiguration = Pick<
	SignInConfiguration,
	'issuer' | 'centralWebLinkAudience' | 'centralCliLinkAudience' | 'accessTokenSeconds'
>;

/**
 * Decides one person-link mint. The two routes are separate surfaces and never share a
 * credential: `/ws/web-token` takes only the browser's session cookie from the issuer's own pages
 * (H3: the exact issuer Origin, a same-origin fetch, a JSON body), and `/ws/cli-token` takes only
 * the CLI's person-fleet token with its DPoP proof, from no browser context at all. Every
 * request-shape refusal comes before any read; the CLI's organization lock comes before the
 * membership read. Returns a result; it never throws for a refusal.
 */
export async function decidePersonLinkMint(props: {
	readonly request: PersonLinkMintRequest;
	readonly configuration: MintConfiguration;
	readonly ports: PersonLinkMintPorts;
}): Promise<PersonLinkMintDecision> {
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
	const body = personLinkTokenRequestSchema.safeParse(request.body);
	if (!body.success) return personLinkMintRefusal(400, 'invalid-request');
	const organization = organizationIdSchema.safeParse(request.organizationSegment);
	if (!organization.success) return personLinkMintRefusal(403, 'organization-refused');
	const organizationId = organization.data;
	const authentication =
		shape.kind === 'browser'
			? await authenticateBrowser(ports)
			: await authenticateCli(ports, shape.credential, organizationId);
	if (authentication.kind === 'refuse') return authentication;
	const { caller } = authentication;
	// S is sampled before the read is dispatched, as the person-fleet issuance requires.
	const snapshotAt = ports.clock.now();
	const snapshot = await ports.readAuthorizationSnapshot(caller, organizationId);
	if (snapshot.kind === 'store-unavailable')
		return personLinkMintRefusal(503, 'authorization-unavailable');
	const decision = decidePersonLinkClaims({
		issuance: {
			snapshot: snapshot.value,
			snapshotAt,
			tokenLifetimeMilliseconds: configuration.accessTokenSeconds * 1000,
			loadedPolicyDigest: fleetPermissionPolicyDigest,
			permissionsForRole: ports.permissionsForRole,
		},
		client: request.client,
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
	return { kind: 'authorized', organizationId, claims: decision.claims, request: body.data };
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
 * `Sec-Fetch-*` header on a cross-site POST, so any of them is refused.
 */
function cliRequestShape(headers: Headers): RequestShape {
	if (headers.has('cookie')) return personLinkMintRefusal(401, 'credential-ambiguous');
	if (headers.has('origin') || headers.has('sec-fetch-site') || headers.has('sec-fetch-mode'))
		return personLinkMintRefusal(403, 'browser-context-refused');
	const accessToken = /^DPoP ([^\s,]+)$/u.exec(headers.get('authorization') ?? '')?.[1];
	const proof = headers.get('dpop');
	if (accessToken === undefined || proof === null || proof.includes(','))
		return personLinkMintRefusal(401, 'proof-refused');
	return { kind: 'cli', credential: { accessToken, proof } };
}

/** `application/json`, with or without parameters; nothing a form or a simple request sends. */
function isJsonContentType(value: string | null): boolean {
	return value !== null && /^application\/json\s*(?:;.*)?$/iu.test(value.trim());
}

async function authenticateBrowser(
	ports: PersonLinkMintPorts,
): Promise<
	{ readonly kind: 'authenticated'; readonly caller: PersonLinkCaller } | PersonLinkMintRefusal
> {
	const session = await ports.authenticateBrowserSession();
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
function refusalForClaims(reason: PersonLinkClaimsRefusal): PersonLinkMintRefusal {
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
