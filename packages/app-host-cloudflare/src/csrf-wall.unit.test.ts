import { expect, it } from 'vitest';

import { appMutationIsSameOrigin } from '#app-host-cloudflare/csrf-wall';
import { returnToSchema } from '#app-host-cloudflare/return-to';

const appOrigin = 'https://app.example.invalid';
it.each([
	{ origin: appOrigin, site: 'same-origin', authorization: false, expected: true },
	{
		origin: 'https://auth.example.invalid',
		site: 'same-site',
		authorization: false,
		expected: false,
	},
	{ origin: appOrigin, site: 'same-site', authorization: false, expected: false },
	{ origin: 'https://evil.invalid', site: 'same-origin', authorization: false, expected: false },
	{ origin: appOrigin, site: '', authorization: false, expected: false },
	{ origin: appOrigin, site: 'same-origin', authorization: true, expected: false },
])('checks the complete mutation wall %j', ({ origin, site, authorization, expected }) => {
	const headers = new Headers({ origin, 'sec-fetch-site': site });
	if (authorization) headers.set('authorization', 'Bearer synthetic');
	expect(
		appMutationIsSameOrigin(
			new Request(appOrigin + '/auth/sign-out', { method: 'POST', headers }),
			appOrigin,
		),
	).toBe(expected);
});

it.each(['//evil.test', 'https://evil.test', '/\\evil.test', '/a#fragment', '/a\u0000b', '/a\nb'])(
	'refuses a non-canonical returnTo %j',
	(path) => {
		expect(returnToSchema.safeParse(path).success).toBe(false);
	},
);
it('keeps a canonical relative path and query', () => {
	expect(returnToSchema.parse('/approvals?filter=waiting')).toBe('/approvals?filter=waiting');
});
