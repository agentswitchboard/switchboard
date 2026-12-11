import { expect, it } from 'vitest';

import {
	signedInNavigationIdentity,
	signedInNavigationMembership,
} from '#sign-in-core/better-auth/sign-in-navigation';
import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organization = {
	organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
	organizationName: 'Research',
	role: 'owner' as const,
};

it.each(['confirmed', 'confirm'] as const)(
	'allows read-only /me and /people navigation when factorPage is %s (no 15-minute lockout loop)',
	(factorPage) => {
		const account = {
			choices: [organization],
			activeOrganization: organization,
			factorPage,
			email: 'owner@example.invalid',
		};
		expect(signedInNavigationMembership(account, new URL('https://sign-in.invalid/me'))).toEqual(
			organization,
		);
		expect(
			signedInNavigationMembership(account, new URL('https://sign-in.invalid/people')),
		).toEqual(organization);
	},
);

it('names the signed-in person in the navigation state the page islands parse (agent surface R7)', () => {
	// Arrange
	const account = { email: 'owner@example.invalid', userId: 'person-synthetic-0001' };

	// Act
	const state = signedInNavigationStateSchema.parse({
		page: '/approvals',
		destinations: ['/approvals', '/me', '/people'],
		activeOrganization: organization,
		choices: [organization],
		showOrganizationAdmin: true,
		...signedInNavigationIdentity(account),
	});

	// Assert
	expect(state.personId).toBe('person-synthetic-0001');
	expect(state.accountEmail).toBe('owner@example.invalid');
	expect(
		signedInNavigationStateSchema.safeParse({
			page: '/approvals',
			destinations: ['/approvals'],
			activeOrganization: organization,
			choices: [organization],
			showOrganizationAdmin: false,
			personId: '',
		}).success,
	).toBe(false);
});

it('still gates initial 2FA enrollment, hidden factor state, missing active organization, null account, and pending CLI continuation', () => {
	expect(signedInNavigationMembership(null, new URL('https://sign-in.invalid/me'))).toBeNull();
	expect(
		signedInNavigationMembership(
			{
				choices: [organization],
				activeOrganization: organization,
				factorPage: 'enroll-app',
				email: 'owner@example.invalid',
			},
			new URL('https://sign-in.invalid/me'),
		),
	).toBeNull();
	expect(
		signedInNavigationMembership(
			{
				choices: [organization],
				activeOrganization: organization,
				factorPage: 'hidden',
				email: 'owner@example.invalid',
			},
			new URL('https://sign-in.invalid/me'),
		),
	).toBeNull();
	expect(
		signedInNavigationMembership(
			{
				choices: [organization],
				activeOrganization: null,
				factorPage: 'confirmed',
				email: 'owner@example.invalid',
			},
			new URL('https://sign-in.invalid/me'),
		),
	).toBeNull();
	expect(
		signedInNavigationMembership(
			{
				choices: [organization],
				activeOrganization: organization,
				factorPage: 'confirmed',
				email: 'owner@example.invalid',
			},
			new URL(
				'https://sign-in.invalid/me?authorize=https%3A%2F%2Fsign-in.invalid%2Fapi%2Fauth%2Foauth2%2Fauthorize',
			),
		),
	).toBeNull();
	expect(
		signedInNavigationMembership(
			{
				choices: [organization],
				activeOrganization: organization,
				factorPage: 'confirmed',
				email: 'owner@example.invalid',
			},
			new URL('https://sign-in.invalid/people?client_id=owner-cli'),
		),
	).toBeNull();
});
