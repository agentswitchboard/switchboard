import {
	personLinkCliMintFamily,
	personLinkWebMintFamily,
	type CliMintVariant,
	type GeneratedMintRefusal,
	type WebMintVariant,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';

export const mcpPortalMintPath =
	'/api/fleet/organizations/{organization_id}/workspaces/{workspace_id}/mcp-token';
export const mcpGrantMintPath = '/api/fleet/organizations/{organization_id}/mcp-connect-grant';
export const mcpSessionMintPath =
	'/api/fleet/organizations/{organization_id}/workspaces/{workspace_id}/mcp-session-token';
export const mcpPersonMintFamilies = [mcpPortalMintPath, mcpGrantMintPath].map((path) => ({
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

/** The CLI's refusals that hold for a machine too; the rest are about its DPoP credential. */
const sharedCliVariants = [
	'non-post',
	'upgrade',
	'cookie',
	'origin',
	'fetch-site',
	'fetch-mode',
	'form-content-type',
] as const satisfies readonly CliMintVariant[];
const machineVariants = [
	'dpop',
	'no-credential',
	'dpop-scheme',
	'basic-scheme',
	'repeated-credential',
	'unsigned-credential',
	'missing-router-run-id',
	'uppercase-session-id',
	'claimed-machine-id',
] as const;
const sessionVariants = [...sharedCliVariants, ...machineVariants] as const;
type SessionMintVariant = (typeof sessionVariants)[number];

function isSharedCliVariant(
	variant: SessionMintVariant,
): variant is (typeof sharedCliVariants)[number] {
	return sharedCliVariants.some((shared) => shared === variant);
}

/** The machine's mint: every variant is refused before central is asked about an enrollment. */
export const mcpSessionMintFamily = {
	route: { method: 'POST', path: mcpSessionMintPath },
	variants: sessionVariants,
	generate(
		organizationId: string,
		workspaceId: string,
		issuer: string,
		variant: SessionMintVariant,
	): GeneratedMintRefusal {
		const pathname = mcpSessionMintPath
			.replace('{organization_id}', organizationId)
			.replace('{workspace_id}', workspaceId);
		const headers = new Headers({
			authorization: 'Bearer fixture-only-machine-token',
			'content-type': 'application/json',
		});
		const body = {
			centralSessionId: '019a3dce-2000-7000-8000-0000000000ab',
			routerRunId: '019a3dce-2000-7000-8000-0000000000cd',
		};
		const refused = (
			status: GeneratedMintRefusal['status'],
			error: string,
			sent: unknown = body,
		): GeneratedMintRefusal => ({
			pathname,
			init: { method: 'POST', headers, body: JSON.stringify(sent) },
			status,
			error,
		});
		if (isSharedCliVariant(variant)) {
			const cli = personLinkCliMintFamily.generate(organizationId, issuer, variant);
			cli.init.headers.delete('dpop');
			cli.init.headers.set('authorization', 'Bearer fixture-only-machine-token');
			return {
				...cli,
				pathname,
				init: { ...cli.init, body: cli.init.method === 'GET' ? '' : JSON.stringify(body) },
			};
		}
		switch (variant) {
			case 'dpop':
				headers.set('dpop', 'fixture-only-proof');
				return refused(401, 'credential-ambiguous');
			case 'no-credential':
				headers.delete('authorization');
				return refused(401, 'machine-token-invalid');
			case 'dpop-scheme':
				headers.set('authorization', 'DPoP fixture-only-machine-token');
				return refused(401, 'machine-token-invalid');
			case 'basic-scheme':
				headers.set('authorization', 'Basic Zml4dHVyZTpvbmx5');
				return refused(401, 'machine-token-invalid');
			case 'repeated-credential':
				headers.append('authorization', 'Bearer fixture-only-machine-token');
				return refused(401, 'machine-token-invalid');
			case 'unsigned-credential':
				return refused(401, 'machine-token-invalid');
			case 'missing-router-run-id':
				return refused(400, 'invalid-request', { centralSessionId: body.centralSessionId });
			case 'uppercase-session-id':
				return refused(400, 'invalid-request', {
					...body,
					centralSessionId: body.centralSessionId.toUpperCase(),
				});
			case 'claimed-machine-id':
				return refused(400, 'invalid-request', { ...body, machineId: body.routerRunId });
			default:
				return variant satisfies never;
		}
	},
} as const;

export const mcpMintFamilies = [...mcpPersonMintFamilies, mcpSessionMintFamily] as const;
