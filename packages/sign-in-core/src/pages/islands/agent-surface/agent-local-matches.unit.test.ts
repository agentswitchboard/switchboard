import { it, expect } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';

import { matchAgentLocalHits } from './agent-local-matches';

it.each(['or', 'ro', 'si', 'rotate key', 'signing keys', 'organization keys'])(
	'only offers the organization keys shortcut to owners with Security for %s',
	(query) => {
		const activeOrganization = {
			organizationId: '019f0000-0000-7000-8000-000000000001',
			organizationName: 'Research',
			role: 'owner',
		};
		for (const [owner, security] of [
			[true, true],
			[false, true],
			[true, false],
		] as const) {
			const navigation = signedInNavigationStateSchema.parse({
				activeOrganization,
				choices: [activeOrganization],
				destinations: security ? ['/me', '/approvals'] : ['/approvals'],
				page: '/approvals',
				showOrganizationAdmin: owner,
			});
			const matches = matchAgentLocalHits(query, {
				navigation,
				knownPasskeys: [],
				knownWorkspaces: [],
			});
			expect(matches).toEqual(
				owner && security
					? [
							{
								matchId: 'security-signing-keys',
								label: 'Organization signing keys',
								href: '/me?tab=signing-keys',
							},
						]
					: [],
			);
		}
	},
);
