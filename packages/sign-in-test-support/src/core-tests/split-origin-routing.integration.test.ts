import { expect, it, vi } from 'vitest';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';

import { createSignInHttpHandler } from '../../../sign-in-core/src/better-auth/sign-in-http-handler';
import { signInConfigurationSchema } from '../../../sign-in-core/src/contracts/deployment-configuration';

it('redirects every legacy SPA route and contribution with queries stripped while retaining canonical approval refusal and single-origin parity', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	const appOrigin = 'https://app.example.invalid';
	try {
		const handler = createSignInHttpHandler(
			{
				...fixture.configuration,
				configuration: signInConfigurationSchema.parse({
					...fixture.configuration.configuration,
					appOrigin,
				}),
			},
			{
				extraSignedInRoutes: [
					{
						id: 'extension-test',
						pathMatcher: (path) => path === '/extension-test',
						title: 'Extension test',
						admit: () => true,
						bootstrapAndCsp: { assets: new Map(), navigationPage: '/me' },
					},
				],
			},
		);
		for (const path of [
			'/',
			'/approvals',
			'/approvals/019a3dce-2000-7000-8000-0000000000a9',
			'/organization-admin',
			'/people',
			'/machines',
			'/extension-test',
		]) {
			const response = await handler(
				new Request(fixture.configuration.configuration.issuer + path + '?untrusted=strip-me', {
					headers: { cookie: fixture.cookie },
				}),
			);
			expect(response.status, path).toBe(303);
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(response.headers.get('location'), path).toBe(appOrigin + path);
		}
		for (const path of [
			'/approvals/BAD',
			'/approvals//evil.invalid',
			'/approvals/019A3DCE-2000-7000-8000-0000000000A9',
		]) {
			const response = await handler(
				new Request(fixture.configuration.configuration.issuer + path),
			);
			expect(response.status).toBe(404);
			expect(response.headers.has('location')).toBe(false);
		}
		for (const appOriginSetting of [undefined, fixture.configuration.configuration.issuer]) {
			const single = createSignInHttpHandler({
				...fixture.configuration,
				configuration: signInConfigurationSchema.parse({
					...fixture.configuration.configuration,
					...(appOriginSetting === undefined ? {} : { appOrigin: appOriginSetting }),
				}),
			});
			const response = await single(
				new Request(fixture.configuration.configuration.issuer + '/approvals', {
					headers: { cookie: fixture.cookie },
				}),
			);
			expect(response.status).toBe(200);
			expect(response.headers.has('location')).toBe(false);
		}
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});
