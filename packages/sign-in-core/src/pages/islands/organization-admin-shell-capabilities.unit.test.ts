import { describe, expect, it } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { canJoinWorkspacesAsOwnerForState } from '#sign-in-core/pages/islands/organization-admin-shell-capabilities';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const pageOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const otherOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a2');

function navigation(
	pageRole: 'owner' | 'member',
	otherRole: 'owner' | 'member',
): SignedInNavigationState {
	const page = { organizationId: pageOrganizationId, organizationName: 'research', role: pageRole };
	const other = { organizationId: otherOrganizationId, organizationName: 'other', role: otherRole };
	return {
		page: '/organization-admin',
		destinations: ['/approvals', '/me'],
		activeOrganization: page,
		choices: [page, other],
		showOrganizationAdmin: pageRole === 'owner',
	};
}

describe('canJoinWorkspacesAsOwnerForState', () => {
	it("follows the page organization's role: an Org Owner may self-join, a member may not", () => {
		expect(
			canJoinWorkspacesAsOwnerForState({
				organizationId: pageOrganizationId,
				navigation: navigation('owner', 'member'),
			}),
		).toBe(true);
		// Owning another organization confers nothing here.
		expect(
			canJoinWorkspacesAsOwnerForState({
				organizationId: pageOrganizationId,
				navigation: navigation('member', 'owner'),
			}),
		).toBe(false);
	});

	it('refuses an organization the navigation does not name', () => {
		expect(
			canJoinWorkspacesAsOwnerForState({
				organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a9'),
				navigation: navigation('owner', 'owner'),
			}),
		).toBe(false);
	});

	it("grants the standalone page, served without the shell, as the Owner's own", () => {
		expect(canJoinWorkspacesAsOwnerForState({ organizationId: pageOrganizationId })).toBe(true);
	});
});
