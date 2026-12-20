import {
	mcpPortalTokenType,
	mcpPortalTokenProfile,
	mcpPortalTokenAudience,
	mcpPortalTokenMaxLifetimeSeconds,
	mcpPortalCallerTokenClaimsSchema,
	mcpConnectGrantProfile,
	mcpConnectGrantTokenClaimsSchema,
	mcpConnectGrantLifetimeSeconds,
	mcpConnectGrantAudience,
	vaultAdminOperatorTokenProfile,
	vaultAdminOperatorTokenType,
	vaultAdminOperatorTokenClaimsSchema,
	vaultAdminOperatorTokenMaxLifetimeSeconds,
	vaultAdminOperatorIssuancePasskeyMaxAgeSeconds,
	vaultAdminOperatorPasskeyMaxAgeSeconds,
	vaultAdminMutationActions,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import {
	organizationStatementClaimsSchema,
	organizationStatementType,
	organizationStatementLifetimeSeconds,
} from '#sign-in-core/contracts/organization-statement';
import {
	personFleetTokenClaimsSchema,
	personFleetTokenProfile,
	authorizationSnapshotWindowHolds,
} from '#sign-in-core/contracts/person-fleet-token';
import {
	absentFactorClaimsSchema,
	confirmedFactorClaimsSchema,
} from '#sign-in-core/contracts/person-identity-contracts';
import {
	personLinkTokenClaimsSchema,
	personLinkTokenLifetimeSeconds,
	personLinkTokenProfiles,
	personLinkTokenType,
} from '#sign-in-core/contracts/person-link-token';
import { webSessionFactorClaimsShape } from '#sign-in-core/contracts/web-session-factors';
import { machinePrincipalSchema } from '#sign-in-core/machine-login/machine-login-contracts';
import { MACHINE_ACCESS_TOKEN_TTL_SECONDS } from '#sign-in-core/machine-login/machine-token-policy';
import type { WatermarkTrack } from '#sign-in-core/signing-keys/custody-operations';

export const signInAccessTokenType = personLinkTokenType;
export interface SigningAudiences {
	readonly issuer: string;
	readonly accessTokenSeconds: number;
	readonly centralIdentityAudience: string;
	readonly centralWebLinkAudience: string;
	readonly centralCliLinkAudience: string;
	readonly centralAdminAudience: string;
	readonly managementAudience: string;
	readonly firstPartyWebClients?: readonly { readonly audience: string }[] | undefined;
	readonly isWorkspaceResourceAudience: (aud: string) => boolean | Promise<boolean>;
	readonly machineLogin?: { readonly machineAudience: string } | undefined;
	readonly vaultAdminOperator?: { readonly allowedAudiences: readonly string[] } | undefined;
}
const required = z.string().min(1);
const common = {
	iss: z.url(),
	aud: required,
	sub: required,
	iat: z.int().nonnegative(),
	exp: z.int().nonnegative(),
};
const oauth = { client_id: required, azp: required, scope: required, jti: required };
const managementBase = z.strictObject({
	...common,
	...oauth,
	sid: required,
	organization_id: z.uuidv7(),
});
const management = z.union([
	managementBase.extend(absentFactorClaimsSchema.shape),
	managementBase.extend(confirmedFactorClaimsSchema.shape),
]);
const web = z
	.strictObject({
		...common,
		...oauth,
		sid: required,
		acr: required.optional(),
		...webSessionFactorClaimsShape,
	})
	.refine((c) => (c.second_factor_at === undefined) === (c.second_factor_method === undefined));
const agent = z.strictObject({
	...common,
	...oauth,
	organization_id: z.uuidv7(),
	workspace_id: z.uuidv7(),
});
const machine = z.strictObject({
	...common,
	...oauth,
	client_id: z.uuidv7(),
	azp: z.uuidv7(),
	principal: machinePrincipalSchema,
	organization_id: z.uuidv7(),
	grant_expires_at: z.int().nonnegative(),
});
const fleet = personFleetTokenClaimsSchema
	.strict()
	.extend({ ...oauth, sub: required, sid: required })
	.refine(authorizationSnapshotWindowHolds)
	.refine(
		(claims) =>
			(claims.second_factor_at === undefined) === (claims.second_factor_method === undefined),
	);
type StandardClaims = z.infer<z.ZodObject<typeof common>>;
export interface TokenProfile {
	readonly typ: string;
	readonly track: WatermarkTrack;
	readonly audiences: readonly string[] | SigningAudiences['isWorkspaceResourceAudience'];
	readonly lifetime: { kind: 'exact' | 'maximum'; seconds: number };
	readonly schema: z.ZodType<StandardClaims>;
}
export function createTokenProfiles(config: SigningAudiences): ReadonlyMap<string, TokenProfile> {
	const profiles = new Map<string, TokenProfile>();
	const access = {
		typ: signInAccessTokenType,
		track: 'other',
		lifetime: { kind: 'maximum', seconds: config.accessTokenSeconds },
	} as const;
	profiles.set('organization-statement', {
		typ: organizationStatementType,
		track: 'statement',
		schema: organizationStatementClaimsSchema,
		audiences: [config.centralIdentityAudience],
		lifetime: { kind: 'maximum', seconds: organizationStatementLifetimeSeconds },
	});
	for (const profile of Object.values(personLinkTokenProfiles)) {
		profiles.set(profile, {
			...access,
			typ: personLinkTokenType,
			schema: personLinkTokenClaimsSchema.refine((claims) => claims.token_profile === profile),
			audiences: [
				profile === personLinkTokenProfiles.web
					? config.centralWebLinkAudience
					: config.centralCliLinkAudience,
			],
			lifetime: { kind: 'exact', seconds: personLinkTokenLifetimeSeconds },
		});
	}
	profiles.set(personFleetTokenProfile, {
		...access,
		schema: fleet,
		audiences: [config.centralAdminAudience],
	});
	profiles.set('management-access', {
		...access,
		schema: management,
		audiences: [config.managementAudience],
	});
	profiles.set('web-session', {
		...access,
		schema: web,
		audiences: config.firstPartyWebClients?.map((item) => item.audience) ?? [],
		lifetime: { kind: 'maximum', seconds: Math.min(config.accessTokenSeconds, 300) },
	});
	profiles.set('agent-access', {
		...access,
		schema: agent,
		audiences: config.isWorkspaceResourceAudience,
	});
	profiles.set('machine-access', {
		...access,
		schema: machine,
		audiences: config.machineLogin ? [config.machineLogin.machineAudience] : [],
		lifetime: { kind: 'maximum', seconds: MACHINE_ACCESS_TOKEN_TTL_SECONDS },
	});
	profiles.set(mcpPortalTokenProfile, {
		...access,
		typ: mcpPortalTokenType,
		schema: mcpPortalCallerTokenClaimsSchema,
		audiences: [mcpPortalTokenAudience],
		lifetime: { kind: 'maximum', seconds: mcpPortalTokenMaxLifetimeSeconds },
	});
	profiles.set(mcpConnectGrantProfile, {
		...access,
		typ: mcpPortalTokenType,
		schema: mcpConnectGrantTokenClaimsSchema,
		audiences: [mcpConnectGrantAudience],
		lifetime: { kind: 'exact', seconds: mcpConnectGrantLifetimeSeconds },
	});
	profiles.set(vaultAdminOperatorTokenProfile, {
		...access,
		typ: vaultAdminOperatorTokenType,
		schema: vaultAdminOperatorTokenClaimsSchema,
		audiences: config.vaultAdminOperator?.allowedAudiences ?? [],
		lifetime: { kind: 'maximum', seconds: vaultAdminOperatorTokenMaxLifetimeSeconds },
	});
	return profiles;
}
export async function validateProfileClaims(input: {
	profile: TokenProfile;
	claims: unknown;
	issuer: string;
	now: number;
	issuing: boolean;
}): Promise<StandardClaims | null> {
	const { profile, now, issuing } = input;
	const parsed = profile.schema.safeParse(input.claims);
	if (!parsed.success) return null;
	const claims = parsed.data;
	const { seconds, kind } = profile.lifetime;
	const duration = claims.exp - claims.iat;
	if (
		claims.iss !== input.issuer ||
		!(typeof profile.audiences === 'function'
			? await profile.audiences(claims.aud)
			: profile.audiences.includes(claims.aud)) ||
		claims.iat < 0 ||
		claims.iat > now ||
		claims.exp <= now ||
		duration <= 0 ||
		duration > seconds ||
		!Number.isSafeInteger(seconds) ||
		(kind === 'exact' && duration !== seconds)
	)
		return null;
	if (profile.schema === vaultAdminOperatorTokenClaimsSchema) {
		const vault = vaultAdminOperatorTokenClaimsSchema.parse(claims);
		if (vaultAdminMutationActions.some((action) => action === vault.vault_action)) {
			const maxAge = issuing
				? vaultAdminOperatorIssuancePasskeyMaxAgeSeconds
				: vaultAdminOperatorPasskeyMaxAgeSeconds;
			if (
				vault.second_factor_at === undefined ||
				vault.second_factor_at > now ||
				now - vault.second_factor_at > maxAge
			)
				return null;
		}
	}
	return claims;
}
