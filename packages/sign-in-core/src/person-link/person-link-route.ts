import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { PersonLinkTokenClaims } from '#sign-in-core/contracts/person-link-token';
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

/** C8 part B: a person's link, one WebSocket upgrade per organization. */
export const personLinkPathPrefix = '/api/fleet/person-link/';

export type PersonLinkRefusalReason =
	| 'method-not-allowed'
	| 'websocket-upgrade-required'
	| 'credential-ambiguous'
	| 'credential-missing'
	| 'origin-refused'
	| 'session-required'
	| 'proof-refused'
	| 'organization-refused'
	| 'authorization-unavailable'
	| 'signing-unavailable'
	| 'central-link-unavailable'
	| 'person-link-not-configured';

export interface PersonLinkRefusal {
	readonly kind: 'refuse';
	readonly status: 401 | 403 | 405 | 503;
	readonly reason: PersonLinkRefusalReason;
}

/**
 * The decision's whole outcome: the caller may have a person-link token with these claims for
 * this organization, or the upgrade is refused. Signing and forwarding come after the
 * organization's fleet-call guard (person-link-guarded-forward.ts), never here.
 */
export type PersonLinkRouteOutcome =
	| {
			readonly kind: 'authorized';
			readonly organizationId: OrganizationId;
			readonly claims: PersonLinkTokenClaims;
	  }
	| PersonLinkRefusal;

/** Who a credential names: the person and the live session it belongs to. */
export interface PersonLinkCaller {
	readonly personId: PersonId;
	readonly sessionId: Uuid7;
}
export type PersonLinkAuthentication =
	| { readonly kind: 'authenticated'; readonly caller: PersonLinkCaller }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };
/**
 * A verified person-fleet token also names the one organization it was issued for: its signed
 * `organization_id`. It opens that organization's link and no other.
 */
export type PersonLinkCliAuthentication =
	| {
			readonly kind: 'authenticated';
			readonly caller: PersonLinkCaller;
			readonly organizationId: OrganizationId;
	  }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };
/**
 * Which organizations an authenticated credential may open a link for. A session cookie is the
 * issuer's own pages, where the URL names the organization; a CLI token is bound to its own.
 */
type PersonLinkCredentialScope =
	| { readonly kind: 'issuer-pages' }
	| { readonly kind: 'organization'; readonly organizationId: OrganizationId };
export type PersonLinkSigning =
	| { readonly kind: 'signed'; readonly token: string }
	| { readonly kind: 'unavailable' };

/** Everything the decision reads from outside, injected: core holds no runtime. */
export interface PersonLinkRoutePorts {
	/** The Better Auth session the cookie names, live and verified. */
	readonly authenticateBrowserSession: () => Promise<PersonLinkAuthentication>;
	/** The person-fleet token and its DPoP proof over this upgrade (htm GET, htu this URL). */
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

export interface PersonLinkUpgradeRequest {
	readonly method: string;
	/** The request's path, as the public route received it. */
	readonly pathname: string;
	readonly headers: Headers;
}

/**
 * Decides one person-link upgrade. Sign-in authenticates the caller (a session cookie with the
 * exact issuer Origin, or a person-fleet token with its DPoP proof; never both), reads the
 * membership live, and decides the short person-link token's claims. It knows no operation and
 * never sees a frame. Returns a result; it never throws for a refusal.
 */
export async function decidePersonLinkRoute(props: {
	readonly request: PersonLinkUpgradeRequest;
	readonly configuration: Pick<
		SignInConfiguration,
		'issuer' | 'centralPersonLinkAudience' | 'accessTokenSeconds'
	>;
	readonly ports: PersonLinkRoutePorts;
}): Promise<PersonLinkRouteOutcome> {
	const { request, configuration, ports } = props;
	if (request.method !== 'GET') return personLinkRefusal(405, 'method-not-allowed');
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
		return personLinkRefusal(405, 'websocket-upgrade-required');
	// Off until the audience is configured, as central treats it: nothing is read, verified or minted.
	const audience = configuration.centralPersonLinkAudience;
	if (audience === undefined) return personLinkRefusal(503, 'person-link-not-configured');
	const authentication = await authenticate({ request, issuer: configuration.issuer, ports });
	if (authentication.kind !== 'authenticated') return authentication;
	const organization = organizationIdSchema.safeParse(
		request.pathname.slice(personLinkPathPrefix.length),
	);
	if (!organization.success) return personLinkRefusal(403, 'organization-refused');
	const organizationId = organization.data;
	// A CLI token opens only the organization it was issued for, whatever else the person may join;
	// refused here, nothing is read, guarded, signed or forwarded.
	if (
		authentication.scope.kind === 'organization' &&
		authentication.scope.organizationId !== organizationId
	)
		return personLinkRefusal(403, 'organization-refused');
	// S is sampled before the read is dispatched, as the person-fleet issuance requires.
	const snapshotAt = ports.clock.now();
	const snapshot = await ports.readAuthorizationSnapshot(authentication.caller, organizationId);
	if (snapshot.kind === 'store-unavailable')
		return personLinkRefusal(503, 'authorization-unavailable');
	const decision = decidePersonLinkClaims({
		issuance: {
			snapshot: snapshot.value,
			snapshotAt,
			tokenLifetimeMilliseconds: configuration.accessTokenSeconds * 1000,
			loadedPolicyDigest: fleetPermissionPolicyDigest,
			permissionsForRole: ports.permissionsForRole,
		},
		issuer: configuration.issuer,
		audience,
		subject: authentication.caller.personId,
		issuedAtSeconds: Math.floor(ports.clock.now() / 1000),
		tokenId: ports.ids.nextId(),
	});
	if (decision.kind === 'refused') return refusalForClaims(decision.reason);
	return { kind: 'authorized', organizationId, claims: decision.claims };
}

async function authenticate(props: {
	readonly request: PersonLinkUpgradeRequest;
	readonly issuer: string;
	readonly ports: PersonLinkRoutePorts;
}): Promise<
	| {
			readonly kind: 'authenticated';
			readonly caller: PersonLinkCaller;
			readonly scope: PersonLinkCredentialScope;
	  }
	| PersonLinkRefusal
> {
	const { headers } = props.request;
	const browser = headers.has('cookie');
	const cli = headers.has('authorization') || headers.has('dpop');
	if (browser && cli) return personLinkRefusal(401, 'credential-ambiguous');
	if (!browser && !cli) return personLinkRefusal(401, 'credential-missing');
	if (browser) {
		// The browser path is the issuer's own pages: any other Origin, or none, is refused.
		if (headers.get('origin') !== new URL(props.issuer).origin)
			return personLinkRefusal(403, 'origin-refused');
		const session = await props.ports.authenticateBrowserSession();
		if (session.kind === 'refused') return personLinkRefusal(401, 'session-required');
		if (session.kind === 'unavailable') return personLinkRefusal(503, 'authorization-unavailable');
		return { kind: 'authenticated', caller: session.caller, scope: { kind: 'issuer-pages' } };
	}
	const accessToken = /^DPoP ([^\s]+)$/u.exec(headers.get('authorization') ?? '')?.[1];
	const proof = headers.get('dpop');
	if (accessToken === undefined || proof === null) return personLinkRefusal(401, 'proof-refused');
	const credential = await props.ports.authenticateCliCredential({ accessToken, proof });
	if (credential.kind === 'refused') return personLinkRefusal(401, 'proof-refused');
	if (credential.kind === 'unavailable') return personLinkRefusal(503, 'authorization-unavailable');
	return {
		kind: 'authenticated',
		caller: credential.caller,
		scope: { kind: 'organization', organizationId: credential.organizationId },
	};
}

/** A live session that ended is 401; every missing authority is the same silent 403. */
function refusalForClaims(reason: PersonLinkClaimsRefusal): PersonLinkRefusal {
	switch (reason) {
		case 'no-session':
		case 'session-expired':
			return personLinkRefusal(401, 'session-required');
		case 'no-organization':
		case 'no-membership':
		case 'subject-missing':
		case 'subject-inactive':
		case 'organization-fence-missing':
		case 'organization-inactive':
			return personLinkRefusal(403, 'organization-refused');
		case 'policy-mismatch':
		case 'unknown-role':
		case 'invalid-window':
		case 'invalid-claims':
			return personLinkRefusal(503, 'authorization-unavailable');
		default:
			return reason satisfies never;
	}
}

/** A refusal of one person-link upgrade, with the status the route answers. */
export function personLinkRefusal(
	status: PersonLinkRefusal['status'],
	reason: PersonLinkRefusalReason,
): PersonLinkRefusal {
	return { kind: 'refuse', status, reason };
}
