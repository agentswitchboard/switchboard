import { expect, it, vi } from 'vitest';

import { noopSignInTracer, scrubSignInSpanRoute } from '#sign-in-core/contracts/sign-in-tracing';

const organizationId = '019a3dce-2000-7000-8000-000000000001';

it.each([
	['/organization-admin?email=fixture@example.invalid#session-cookie', '/organization-admin'],
	[
		`/api/fleet/organizations/${organizationId}/ws/web-token?token=fixture`,
		'/api/fleet/organizations/:id/ws/web-token',
	],
	[
		'/api/fleet/organizations/fixture%40example.invalid/ws/cli-token',
		'/api/fleet/organizations/:id/ws/cli-token',
	],
	[
		`/api/fleet/organizations/${organizationId}/ws/tui-gateway-token?token=fixture`,
		'/api/fleet/organizations/:id/ws/tui-gateway-token',
	],
	[
		`/api/auth/organization/${organizationId}/people/fixture@example.invalid`,
		'/api/auth/organization/:id/*',
	],
	['/api/auth/organization/people-list', '/api/auth/organization/people-list'],
	[`/approvals/${organizationId}`, '/approvals/:id'],
	['/approvals/eyJhbGciOiJFZERTQSJ9.fixture.signature', '/approvals/:id'],
	['/api/auth/callback/fixture@example.invalid', '/unknown'],
	['/unknown/better-auth.session_token=fixture', '/unknown'],
	['/api/auth/callback/google?code=fixture&state=fixture', '/api/auth/callback/google'],
])('scrubs %s to the fixed route label %s', (pathname: string, route: string): void => {
	expect(scrubSignInSpanRoute(pathname)).toBe(route);
	expect(scrubSignInSpanRoute(route)).toBe(route);
});

it('returns the operation promise directly and invokes the operation once', async (): Promise<void> => {
	const answer = Promise.resolve({ status: 200 });
	const run = vi.fn((): typeof answer => answer);

	const result = noopSignInTracer.withSpan('test.span', {}, run);

	expect(result).toBe(answer);
	await expect(result).resolves.toEqual({ status: 200 });
	expect(run).toHaveBeenCalledTimes(1);
});

it('preserves the original operation rejection', async (): Promise<void> => {
	const failure = new Error('operation failed');
	const run = vi.fn(async (): Promise<never> => {
		throw failure;
	});

	await expect(noopSignInTracer.withSpan('test.span', {}, run)).rejects.toBe(failure);
	expect(run).toHaveBeenCalledTimes(1);
});
