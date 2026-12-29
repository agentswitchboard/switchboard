import { expect, it, vi } from 'vitest';

import {
	formatServerTimingHeader,
	appendServerTimingHeader,
	noopSignInTracer,
	scrubSignInSpanRoute,
} from '#sign-in-core/contracts/sign-in-tracing';

const organizationId = '019a3dce-2000-7000-8000-000000000001';

it.each([
	['/boards?tab=fixture', '/boards'],
	['/settings#fixture', '/settings'],
	['/auth/login?returnTo=fixture', '/auth/login'],
	['/auth/callback?code=fixture&state=fixture', '/auth/callback'],
	['/auth/step-up?acr_values=fixture', '/auth/step-up'],
	['/auth/sign-out?fixture', '/auth/sign-out'],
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
		`/api/fleet/organizations/${organizationId}/workspaces/${organizationId}/mcp-session-token?token=fixture`,
		'/api/fleet/organizations/:id/workspaces/:workspaceId/mcp-session-token',
	],
	[
		'/api/fleet/organizations/fixture%40example.invalid/workspaces/fixture/mcp-token',
		'/api/fleet/organizations/:id/workspaces/:workspaceId/mcp-token',
	],
	[
		`/api/fleet/organizations/${organizationId}/mcp-connect-grant`,
		'/api/fleet/organizations/:id/mcp-connect-grant',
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

it('restricts timing metadata to bounded tokens and finite nonnegative durations', () => {
	expect(
		formatServerTimingHeader([
			{ name: 'cold', desc: '1' },
			{ name: 'read_1-test', durMs: 12.34, desc: 'A.1' },
			{ name: 'bad\r\n', durMs: 1 },
			{ name: 'Total' },
			{ name: 'bad;desc=leak' },
			{ name: 'setup', durMs: -1, desc: 'x'.repeat(33) },
			{ name: 'app', durMs: Infinity, desc: '"/?token' },
			{ name: 'done', durMs: NaN, desc: 'a\r\n' },
		]),
	).toBe('cold;desc="1", read_1-test;dur=12.3;desc="A.1", setup, app, done');
});

it('appends timing without folding cookies or replacing existing headers', async () => {
	const headers = new Headers({ 'server-timing': 'earlier', 'cache-control': 'no-store' });
	const cookies = ['first=a; Expires=Wed, 21 Oct 2037 07:28:00 GMT', 'second=b; HttpOnly'];
	for (const cookie of cookies) headers.append('set-cookie', cookie);
	const original = new Response('payload', { status: 201, statusText: 'Created', headers });
	const result = appendServerTimingHeader(original, [{ name: 'total', durMs: 0 }]);
	expect(result.status).toBe(201);
	expect(result.statusText).toBe('Created');
	expect(result.headers.getSetCookie()).toEqual(cookies);
	expect(result.headers.get('cache-control')).toBe('no-store');
	expect(result.headers.get('server-timing')).toBe('earlier, total;dur=0.0');
	expect(original.headers.get('server-timing')).toBe('earlier');
	expect(original.bodyUsed).toBe(false);
	expect(await result.text()).toBe('payload');
});
