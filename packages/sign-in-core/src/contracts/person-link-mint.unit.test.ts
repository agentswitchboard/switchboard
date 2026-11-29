import { expect, it } from 'vitest';

import {
	centralPersonLinkUrl,
	matchPersonLinkTokenPath,
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	personLinkTokenRequestSchema,
} from '#sign-in-core/contracts/person-link-mint';

const organizationId = '019a3dce-2000-7000-8000-000000000001';

it('the mint answer is exactly { token, url }: any other key, such as expiresAt or protocol, is refused', (): void => {
	// Arrange
	const answer = { token: 'header.claims.signature', url: 'wss://central.example.invalid/v1/x' };

	// Act / Assert
	expect(personLinkTokenAnswerSchema.parse(answer)).toEqual(answer);
	expect(Object.keys(personLinkTokenAnswerSchema.shape).toSorted()).toEqual(['token', 'url']);
	for (const extra of [{ expiresAt: 1 }, { protocol: 'switchboard.v1' }])
		expect(personLinkTokenAnswerSchema.safeParse({ ...answer, ...extra }).success).toBe(false);
	expect(personLinkTokenAnswerSchema.safeParse({ token: answer.token }).success).toBe(false);
});

it('names each surface its own mint path and central route', (): void => {
	expect(personLinkTokenPath({ organizationId, client: 'web' })).toBe(
		`/api/fleet/organizations/${organizationId}/ws/web-token`,
	);
	expect(personLinkTokenPath({ organizationId, client: 'cli' })).toBe(
		`/api/fleet/organizations/${organizationId}/ws/cli-token`,
	);
	expect(
		centralPersonLinkUrl({
			centralWebSocketOrigin: 'wss://central.example.invalid',
			organizationId,
			client: 'cli',
		}),
	).toBe(`wss://central.example.invalid/v1/organizations/${organizationId}/ws/cli`);
});

it('offers exactly the protocol and the bearer, in that order', (): void => {
	expect(personLinkSubprotocols('a.b.c')).toEqual(['switchboard.v1', 'bearer.a.b.c']);
});

it.each([
	[`/api/fleet/organizations/${organizationId}/ws/web-token`, { kind: 'mint', client: 'web' }],
	[`/api/fleet/organizations/${organizationId}/ws/cli-token`, { kind: 'mint', client: 'cli' }],
	[`/api/fleet/organizations/${organizationId}/ws/admin-token`, { kind: 'family-only' }],
	[`/api/fleet/organizations/${organizationId}/ws/web-token/`, null],
	[`/api/fleet/organizations/a/b/ws/web-token`, null],
	[`/api/fleet/person-link/${organizationId}`, null],
] as const)('matches %s', (pathname, expected): void => {
	const matched = matchPersonLinkTokenPath(pathname);
	expect(
		matched === null
			? null
			: { kind: matched.kind, ...('client' in matched ? { client: matched.client } : {}) },
	).toEqual(expected);
});

it('takes an empty body or the one recovery flag, and nothing else', (): void => {
	expect(personLinkTokenRequestSchema.safeParse({}).success).toBe(true);
	expect(personLinkTokenRequestSchema.safeParse({ previousAttempt: 'not-opened' }).success).toBe(
		true,
	);
	expect(personLinkTokenRequestSchema.safeParse({ previousAttempt: 'refused' }).success).toBe(
		false,
	);
	expect(personLinkTokenRequestSchema.safeParse({ organizationId }).success).toBe(false);
	expect(personLinkTokenRequestSchema.safeParse(null).success).toBe(false);
});
