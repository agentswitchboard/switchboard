import { z } from 'zod';

import type { PersonLinkClaims_Deserialize } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import type { AssertWireType, WireTypesEqual } from '#sign-in-core/central-link/wire-type-equality';
import {
	authorizationSnapshotWindowHolds,
	confirmedFactorShape,
	personFleetApplicationClaimsShape,
} from '#sign-in-core/contracts/person-fleet-token';
import { uuid7Schema, type Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import type { FleetPermission } from '#sign-in-core/organizations/fleet-permission';
import type { SecondFactorMethod } from '#sign-in-core/second-factors/second-factor-step-up';
import {
	personIdSchema,
	type OrganizationId,
	type PersonId,
} from '#sign-in-core/storage/models/sign-in-store';

/** The JOSE `typ` of the person-link token: an access token, as central's link policy requires. */
export const personLinkTokenType = 'at+jwt';
/** Each token lives exactly this long; central refuses a lifetime over 60 seconds. */
export const personLinkTokenLifetimeSeconds = 60;

/**
 * The client surface a person-link token is minted for. Each has its own sign-in mint route,
 * central audience, `token_profile` and central route (central's `PersonClientType`).
 */
export type PersonLinkClient = 'web' | 'cli';
export const personLinkTokenProfiles = {
	web: 'person-ws-web',
	cli: 'person-ws-cli',
} as const satisfies Readonly<Record<PersonLinkClient, string>>;

const epochSecondsClaimSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * The closed person-link claim set central's `PersonLinkClaims` decodes: the person-fleet token's
 * authorization facts under the surface's own profile and single-string audience, with the
 * person's session `sid`, a single-use `jti` and no `cnf`. The socket central accepts is the
 * binding, so the token is never key-bound.
 */
const personLinkTokenShape = {
	iss: z.url(),
	aud: z.string().min(1),
	sub: personIdSchema,
	sid: uuid7Schema,
	iat: epochSecondsClaimSchema,
	exp: epochSecondsClaimSchema,
	jti: uuid7Schema,
	...personFleetApplicationClaimsShape,
	token_profile: z.enum([personLinkTokenProfiles.web, personLinkTokenProfiles.cli]),
} as const;

export const personLinkTokenClaimsSchema = z
	.union([
		z.strictObject({ ...personLinkTokenShape, ...confirmedFactorShape }),
		z.strictObject(personLinkTokenShape),
	])
	.refine(
		(claims) => claims.exp - claims.iat === personLinkTokenLifetimeSeconds,
		'The person-link token expires exactly 60 seconds after its issue',
	)
	.refine(
		authorizationSnapshotWindowHolds,
		'The snapshot deadline must follow S by at most the person token lifetime',
	);
export type PersonLinkTokenClaims = z.infer<typeof personLinkTokenClaimsSchema>;

/** Sign-in's narrower local policy over central's decoder, which takes optional nullable factors. */
type PersonLinkTokenWireClaims = Omit<
	PersonLinkClaims_Deserialize,
	| 'sub'
	| 'sid'
	| 'jti'
	| 'token_profile'
	| 'organization_id'
	| 'authorization_subject_id'
	| 'permissions'
	| 'second_factor_at'
	| 'second_factor_method'
> & {
	sub: PersonId;
	sid: Uuid7;
	jti: Uuid7;
	token_profile: (typeof personLinkTokenProfiles)[PersonLinkClient];
	organization_id: OrganizationId;
	authorization_subject_id: Uuid7;
	permissions: readonly FleetPermission[];
	second_factor_at?: Exclude<PersonLinkClaims_Deserialize['second_factor_at'], null | undefined>;
	second_factor_method?: SecondFactorMethod;
};
/** Both arms of the local schema as one shape: the factor pair is present together or not at all. */
type PersonLinkTokenLocalClaims = Omit<
	PersonLinkTokenClaims,
	'second_factor_at' | 'second_factor_method'
> & {
	second_factor_at?: number;
	second_factor_method?: SecondFactorMethod;
};
/** Every claim sign-in signs is one central's `PersonLinkClaims` decodes, and no other. */
export type PersonLinkTokenClaimType = AssertWireType<
	WireTypesEqual<PersonLinkTokenLocalClaims, PersonLinkTokenWireClaims>
>;
