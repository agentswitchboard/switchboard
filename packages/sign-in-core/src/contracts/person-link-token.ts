import { z } from 'zod';

import type { PersonLinkClaims_Deserialize } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import type { AssertWireType, WireTypesEqual } from '#sign-in-core/central-link/wire-type-equality';
import {
	authorizationSnapshotWindowHolds,
	confirmedFactorShape,
	personFleetApplicationClaimsShape,
} from '#sign-in-core/contracts/person-fleet-token';
import { canonicalTargetMachineIdSchema } from '#sign-in-core/contracts/person-link-mint';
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
export const personWebLinkSnapshotWindowMaximumMilliseconds = 3_600_000;

/**
 * Each mint has a distinct profile. The gateway shares the CLI audience and socket route.
 */
export type PersonLinkClient = 'web' | 'cli' | 'tui-gateway';
export const personLinkTokenProfiles = {
	web: 'person-ws-web',
	cli: 'person-ws-cli',
	'tui-gateway': 'person-ws-tui-gateway',
} as const satisfies Readonly<Record<PersonLinkClient, string>>;

export { canonicalTargetMachineIdSchema };

const epochSecondsClaimSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * The closed person-link claim set carries the person-fleet token's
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
} as const;
const webCliShape = {
	...personLinkTokenShape,
	token_profile: z.enum([personLinkTokenProfiles.web, personLinkTokenProfiles.cli]),
} as const;
const tuiGatewayShape = {
	...personLinkTokenShape,
	token_profile: z.literal(personLinkTokenProfiles['tui-gateway']),
	target_machine_id: canonicalTargetMachineIdSchema,
} as const;

export const personLinkTokenClaimsSchema = z
	.union([
		z.strictObject({ ...webCliShape, ...confirmedFactorShape }),
		z.strictObject(webCliShape),
		z.strictObject({ ...tuiGatewayShape, ...confirmedFactorShape }),
		z.strictObject(tuiGatewayShape),
	])
	.refine(
		(claims) => claims.exp - claims.iat === personLinkTokenLifetimeSeconds,
		'The person-link token expires exactly 60 seconds after its issue',
	)
	.refine((claims): boolean => {
		if (claims.token_profile !== personLinkTokenProfiles.web)
			return authorizationSnapshotWindowHolds(claims);
		const duration =
			claims.authorization_snapshot_valid_until_ms - claims.authorization_snapshot_at_ms;
		return (
			duration > 0 &&
			duration <= personWebLinkSnapshotWindowMaximumMilliseconds &&
			claims.authorization_snapshot_valid_until_ms <= claims.session_expires_at_ms
		);
	}, 'Invalid authorization window for the link profile');
export type PersonLinkTokenClaims = z.infer<typeof personLinkTokenClaimsSchema>;

/** Sign-in's narrower local policy over central's decoder, which takes optional nullable factors. */
type PersonLinkCommonWireClaims = Omit<
	PersonLinkClaims_Deserialize,
	| 'sub'
	| 'sid'
	| 'jti'
	| 'token_profile'
	| 'target_machine_id'
	| 'organization_id'
	| 'authorization_subject_id'
	| 'permissions'
	| 'second_factor_at'
	| 'second_factor_method'
> & {
	sub: PersonId;
	sid: Uuid7;
	jti: Uuid7;
	organization_id: OrganizationId;
	authorization_subject_id: Uuid7;
	permissions: readonly FleetPermission[];
	second_factor_at?: Exclude<PersonLinkClaims_Deserialize['second_factor_at'], null | undefined>;
	second_factor_method?: SecondFactorMethod;
};
type PersonLinkWebCliWireClaims = PersonLinkCommonWireClaims & {
	token_profile: (typeof personLinkTokenProfiles)['web' | 'cli'];
};
type GatewayProfile = { token_profile: (typeof personLinkTokenProfiles)['tui-gateway'] };
type PersonLinkTuiGatewayWireClaims = PersonLinkCommonWireClaims &
	GatewayProfile & {
		target_machine_id: Exclude<
			PersonLinkClaims_Deserialize['target_machine_id'],
			null | undefined
		> &
			Uuid7;
	};

/** Compare each profile with Specta's optional factors after separating the target-bearing arms. */
type WithOptionalFactors<Claims> = Omit<Claims, 'second_factor_at' | 'second_factor_method'> &
	Partial<
		Pick<
			Extract<Claims, { second_factor_at: number; second_factor_method: SecondFactorMethod }>,
			'second_factor_at' | 'second_factor_method'
		>
	>;
type PersonLinkWebCliLocalClaims = WithOptionalFactors<
	Exclude<PersonLinkTokenClaims, GatewayProfile>
>;
type PersonLinkTuiGatewayLocalClaims = WithOptionalFactors<
	Extract<PersonLinkTokenClaims, GatewayProfile>
>;
export type PersonLinkTokenClaimType = AssertWireType<
	WireTypesEqual<PersonLinkWebCliLocalClaims, PersonLinkWebCliWireClaims>
>;
export type PersonLinkTuiGatewayClaimType = AssertWireType<
	WireTypesEqual<PersonLinkTuiGatewayLocalClaims, PersonLinkTuiGatewayWireClaims>
>;
