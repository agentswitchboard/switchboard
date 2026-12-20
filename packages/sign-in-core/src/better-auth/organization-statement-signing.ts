import { signProfileToken } from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import type { OrganizationStampClaims_Deserialize } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	organizationStatementClaimsSchema,
	type OrganizationStatementSigningRequest,
} from '#sign-in-core/contracts/organization-statement';
import type { SignInClock } from '#sign-in-core/contracts/sign-in-platform';
import type { SwitchboardTokenSigner } from '#sign-in-core/signing-keys/switchboard-token-signer';

export async function signOrganizationStatement(props: {
	readonly tokenSigner: SwitchboardTokenSigner;
	readonly request: OrganizationStatementSigningRequest;
	readonly configuration: Pick<
		SignInConfiguration,
		'issuer' | 'centralIdentityAudience' | 'organizationStatementLifetimeSeconds'
	>;
	readonly clock: SignInClock;
}): Promise<string> {
	const issuedAt = Math.floor(props.clock.now() / 1000);
	const claims = organizationStatementClaimsSchema.parse({
		purpose: 'fleet-organization-stamp',
		version: 1,
		iss: props.configuration.issuer,
		aud: props.configuration.centralIdentityAudience,
		sub: props.request.organizationId,
		organization_id: props.request.organizationId,
		iat: issuedAt,
		exp: issuedAt + props.configuration.organizationStatementLifetimeSeconds,
		...(props.request.replaces === undefined ? {} : { replaces: props.request.replaces }),
	} satisfies OrganizationStampClaims_Deserialize);
	return signProfileToken(props.tokenSigner, 'organization-statement', claims);
}
