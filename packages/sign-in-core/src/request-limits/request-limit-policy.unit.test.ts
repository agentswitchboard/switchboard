import { expect, it } from 'vitest';

import {
	classifySignInRequest,
	requestLimitAddressKey,
	signInRequestPolicies,
} from '#sign-in-core/request-limits/request-limit-policy';

it.each([
	['/api/fleet/signed-in-route-context', 'service-page', 100, 10],
	['/api/fleet/organizations/org/workspaces/ws/mcp-token', 'person-link-token', 30, 60],
	['/api/fleet/organizations/org/mcp-connect-grant', 'person-link-token', 30, 60],
	// Several Macs share one office address, so the address only bounds floods here.
	[
		'/api/fleet/organizations/org/workspaces/ws/mcp-session-token',
		'mcp-session-token-ingress',
		300,
		60,
	],
	['/api/auth/sign-in/social', 'sign-in', 3, 10],
	['/api/auth/sign-up/email', 'sign-in', 3, 10],
	['/api/auth/callback/google', 'callback-passkey', 10, 60],
	['/api/auth/passkey/confirm', 'callback-passkey', 10, 60],
	['/api/auth/passkey/list-user-passkeys', 'other', 100, 10],
	['/api/auth/passkey/generate-register-options', 'callback-passkey', 10, 60],
	['/api/auth/passkey/generate-authenticate-options', 'callback-passkey', 10, 60],
	['/api/auth/passkey/verify-registration', 'callback-passkey', 10, 60],
	['/api/auth/passkey/verify-authentication', 'callback-passkey', 10, 60],
	['/api/auth/passkey/update-passkey', 'callback-passkey', 10, 60],
	['/api/auth/passkey/remove', 'callback-passkey', 10, 60],
	['/api/auth/two-factor/verify-totp', 'second-factor-code', 5, 60],
	['/api/auth/two-factor/verify-backup-code', 'second-factor-code', 5, 60],
	['/api/auth/cli-device/lookup', 'device-code-entry', 5, 60],
	['/api/auth/cli-device/approve', 'device-decision', 10, 60],
	['/api/auth/cli-device/deny', 'device-decision', 10, 60],
	['/api/auth/device/verify', 'device-code-entry', 5, 60],
	['/api/auth/device/approve', 'device-decision', 10, 60],
	['/api/auth/device/deny', 'device-decision', 10, 60],
	['/api/auth/device/code', 'device-code-request', 5, 60],
	['/api/auth/oauth2/token', 'oauth-token', 30, 60],
	['/sign-in', 'service-page', 100, 10],
	['/owner-ready', 'service-page', 100, 10],
	['/api/auth/owner/bootstrap', 'service-page', 100, 10],
	['/api/auth/organization/invite-member', 'other', 100, 10],
	['/api/auth/organization/person-membership', 'other', 100, 10],
	['/api/auth/organization/workspace-member-candidate', 'other', 100, 10],
	// H3: all person-link mints share one bucket at the oauth-token rate.
	[
		'/api/fleet/organizations/019a3dce-2000-7000-8000-000000000001/ws/tui-gateway-token',
		'person-link-token',
		30,
		60,
	],
	[
		'/api/fleet/organizations/019a3dce-2000-7000-8000-000000000001/ws/web-token',
		'person-link-token',
		30,
		60,
	],
	[
		'/api/fleet/organizations/019a3dce-2000-7000-8000-000000000001/ws/cli-token',
		'person-link-token',
		30,
		60,
	],
	['/api/fleet/organizations/not-an-id/ws/other-token', 'person-link-token', 30, 60],
	// Sign-in serves no link: these retired paths are ordinary unoffered routes.
	['/api/fleet/link/019a3dce-2000-7000-8000-000000000001', 'other', 100, 10],
	['/api/fleet/person-link/019a3dce-2000-7000-8000-000000000001', 'other', 100, 10],
	['/unoffered', 'other', 100, 10],
] as const)(
	'R52 classifies %s and assigns its independent native rule',
	(path, expectedClass, max, windowSeconds) => {
		const requestClass = classifySignInRequest(path);
		expect(requestClass).toBe(expectedClass);
		expect(signInRequestPolicies[requestClass].provider).toEqual({ max, windowSeconds });
	},
);

it('limits the workspace member lookup in the person-membership lookup’s class and outer binding', () => {
	// Arrange / Act
	const lookupClass = classifySignInRequest('/api/auth/organization/person-membership');
	const candidateClass = classifySignInRequest('/api/auth/organization/workspace-member-candidate');

	// Assert: one class, so one outer per-address bucket on both hosts.
	expect(candidateClass).toBe(lookupClass);
	expect(signInRequestPolicies[candidateClass].binding).toBe('AUTH_REQUESTS');
});

it('limits all mints together on their own outer binding, 30 per 60 seconds', () => {
	expect(signInRequestPolicies['person-link-token']).toEqual({
		binding: 'PERSON_LINK_TOKENS',
		outer: { max: 30, windowSeconds: 60 },
		provider: { max: 30, windowSeconds: 60 },
	});
});

it('counts machine session mints on the existing bindings, 30 per 60 seconds for each key', () => {
	expect(signInRequestPolicies['mcp-session-token-ingress']).toEqual({
		binding: 'AUTH_REQUESTS',
		outer: { max: 300, windowSeconds: 60 },
		provider: { max: 300, windowSeconds: 60 },
	});
	expect(signInRequestPolicies['mcp-session-token']).toEqual({
		binding: 'PERSON_LINK_TOKENS',
		outer: { max: 30, windowSeconds: 60 },
		provider: { max: 30, windowSeconds: 60 },
	});
});

it('uses the host-normalized key and one fallback for an absent address', () => {
	expect(requestLimitAddressKey('192.0.2.9')).toBe('192.0.2.9');
	expect(requestLimitAddressKey('2001:0db8:0001:0002:0000:0000:0000:0000')).toBe(
		'2001:0db8:0001:0002:0000:0000:0000:0000',
	);
	expect(requestLimitAddressKey(null)).toBe('no-trusted-address');
	expect(requestLimitAddressKey('')).toBe('no-trusted-address');
});
