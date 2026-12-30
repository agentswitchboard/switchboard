import {
	personLinkTokenClaimsSchema,
	personLinkTokenLifetimeSeconds,
	personLinkTokenProfiles,
	personWebLinkSnapshotWindowMaximumMilliseconds,
	type PersonLinkTokenClaims,
} from '#sign-in-core/contracts/person-link-token';
import type { Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import {
	decidePersonFleetIssuance,
	type PersonFleetIssuanceRefusal,
} from '#sign-in-core/organizations/person-fleet-issuance';
import type { PersonId } from '#sign-in-core/storage/models/sign-in-store';

export type PersonLinkClaimsRefusal = PersonFleetIssuanceRefusal | 'invalid-claims';
type PersonLinkTarget =
	| { readonly client: 'web' | 'cli'; readonly targetMachineId?: undefined }
	| { readonly client: 'tui-gateway'; readonly targetMachineId: Uuid7 };
export type PersonLinkClaimsDecision =
	| { readonly kind: 'mint'; readonly claims: PersonLinkTokenClaims }
	| { readonly kind: 'refused'; readonly reason: PersonLinkClaimsRefusal };

/**
 * Pure: the person-fleet claim builder's decision, re-profiled for one client surface's
 * person-link token. The authorization facts and every refusal are the person-fleet issuance's
 * own; this adds the issuer, the surface's audience and `token_profile`, the subject and its
 * session, a 60-second lifetime and the single-use `jti`. The token is never key-bound, so there
 * is no `cnf` (the closed schema refuses one).
 */
export function decidePersonLinkClaims(
	props: PersonLinkTarget & {
		readonly issuance: Parameters<typeof decidePersonFleetIssuance>[0];
		readonly issuer: string;
		/** The deployment's central audience for this surface. */
		readonly audience: string;
		readonly subject: PersonId;
		/** The person's live sign-in session the credential names. */
		readonly sessionId: Uuid7;
		readonly issuedAtSeconds: number;
		readonly tokenId: Uuid7;
	},
): PersonLinkClaimsDecision {
	const issuance = decidePersonFleetIssuance(props.issuance);
	if (issuance.kind === 'refused') return issuance;
	const claims = personLinkTokenClaimsSchema.safeParse({
		...issuance.claims,
		authorization_snapshot_valid_until_ms:
			props.client === 'web'
				? Math.min(
						issuance.claims.authorization_snapshot_at_ms +
							personWebLinkSnapshotWindowMaximumMilliseconds,
						issuance.claims.session_expires_at_ms,
					)
				: issuance.claims.authorization_snapshot_valid_until_ms,
		token_profile: personLinkTokenProfiles[props.client],
		...(props.client === 'tui-gateway' ? { target_machine_id: props.targetMachineId } : {}),
		iss: props.issuer,
		aud: props.audience,
		sub: props.subject,
		sid: props.sessionId,
		iat: props.issuedAtSeconds,
		exp: props.issuedAtSeconds + personLinkTokenLifetimeSeconds,
		jti: props.tokenId,
	});
	return claims.success
		? { kind: 'mint', claims: claims.data }
		: { kind: 'refused', reason: 'invalid-claims' };
}
