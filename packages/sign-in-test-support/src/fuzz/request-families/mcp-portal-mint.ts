import {
	personLinkWebMintFamily,
	type GeneratedMintRefusal,
	type WebMintVariant,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';

export const mcpPortalMintPath =
	'/api/fleet/organizations/{organization_id}/workspaces/{workspace_id}/mcp-token';
export const mcpGrantMintPath = '/api/fleet/organizations/{organization_id}/mcp-connect-grant';
export const mcpMintFamilies = [mcpPortalMintPath, mcpGrantMintPath].map((path) => ({
	route: { method: 'POST', path },
	variants: personLinkWebMintFamily.variants,
	generate(
		organizationId: string,
		workspaceId: string,
		issuer: string,
		variant: WebMintVariant,
	): GeneratedMintRefusal {
		const sample = personLinkWebMintFamily.generate(organizationId, issuer, variant);
		return {
			...sample,
			pathname: path
				.replace('{organization_id}', organizationId)
				.replace('{workspace_id}', workspaceId),
		};
	},
}));
