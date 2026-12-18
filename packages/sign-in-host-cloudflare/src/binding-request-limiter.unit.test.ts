import { classifySignInRequest, requestLimitAddressKey } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { createBindingRequestLimiter } from '#sign-in-host-cloudflare/binding-request-limiter';

it('uses the attempts binding for factor codes and the auth binding for service pages, with class/address keys', async () => {
	const calls: { readonly binding: string; readonly key: string }[] = [];
	const limiter = createBindingRequestLimiter({
		signInAttempts: {
			limit: async ({ key }) => {
				calls.push({ binding: 'attempts', key });
				return { success: false };
			},
		},
		authRequests: {
			limit: async ({ key }) => {
				calls.push({ binding: 'auth', key });
				return { success: true };
			},
		},
		personLinkTokens: {
			limit: async ({ key }) => {
				calls.push({ binding: 'person-link-tokens', key });
				return { success: true };
			},
		},
	});
	const address = requestLimitAddressKey('192.0.2.1');
	expect(await limiter.allow({ requestClass: 'second-factor-code', address })).toEqual({
		kind: 'limited',
		retryAfterSeconds: 60,
	});
	expect(await limiter.allow({ requestClass: 'service-page', address })).toEqual({
		kind: 'allowed',
	});
	expect(calls).toEqual([
		{ binding: 'attempts', key: 'second-factor-code:192.0.2.1' },
		{ binding: 'auth', key: 'service-page:192.0.2.1' },
	]);
});

it.each(['throw', 'malformed'] as const)(
	'refuses to invent an allowance when the binding is %s',
	async (failure) => {
		const binding = {
			limit: async (): Promise<unknown> => {
				if (failure === 'throw') throw new Error('Controlled binding failure');
				return { success: 'yes' };
			},
		};
		const limiter = createBindingRequestLimiter({
			signInAttempts: binding,
			authRequests: binding,
			personLinkTokens: binding,
		});
		expect(
			await limiter.allow({ requestClass: 'sign-in', address: requestLimitAddressKey(null) }),
		).toEqual({ kind: 'unavailable' });
	},
);

it('counts all person-link mints on their own binding, one bucket per address, and refuses when it says no', async () => {
	// Arrange: the mints' binding refuses; the other two would allow anything.
	const calls: { readonly binding: string; readonly key: string }[] = [];
	type TestBinding = Parameters<typeof createBindingRequestLimiter>[0]['authRequests'];
	const allowing = (binding: string): TestBinding => ({
		limit: async ({ key }): Promise<{ readonly success: boolean }> => {
			calls.push({ binding, key });
			return { success: true };
		},
	});
	const limiter = createBindingRequestLimiter({
		signInAttempts: allowing('attempts'),
		authRequests: allowing('auth'),
		personLinkTokens: {
			limit: async ({ key }) => {
				calls.push({ binding: 'person-link-tokens', key });
				return { success: false };
			},
		},
	});
	const address = requestLimitAddressKey('192.0.2.7');

	// Act: one mint of each surface, classified as the handler classifies them.
	const web = await limiter.allow({
		requestClass: classifySignInRequest(
			'/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/web-token',
		),
		address,
	});
	const cli = await limiter.allow({
		requestClass: classifySignInRequest(
			'/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/cli-token',
		),
		address,
	});

	const gateway = await limiter.allow({
		requestClass: classifySignInRequest(
			'/api/fleet/organizations/11111111-1111-7111-8111-111111111111/ws/tui-gateway-token',
		),
		address,
	});

	// Assert: only the mints' binding was asked.
	expect(gateway).toEqual({ kind: 'limited', retryAfterSeconds: 60 });
	expect(web).toEqual({ kind: 'limited', retryAfterSeconds: 60 });
	expect(cli).toEqual({ kind: 'limited', retryAfterSeconds: 60 });
	expect(calls).toEqual([
		{ binding: 'person-link-tokens', key: 'person-link-token:192.0.2.7' },
		{ binding: 'person-link-tokens', key: 'person-link-token:192.0.2.7' },
		{ binding: 'person-link-tokens', key: 'person-link-token:192.0.2.7' },
	]);
});
