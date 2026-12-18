import { expect, it } from 'vitest';

import {
	centralPersonLinkUrl,
	isDialablePersonLinkUrl,
	matchPersonLinkTokenPath,
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	personLinkTokenRequestSchema,
	tuiGatewayLinkTokenRequestSchema,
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

it('mints separately for the TUI gateway and dials only the CLI socket', (): void => {
	const client = 'tui-gateway';
	const path = `/api/fleet/organizations/${organizationId}/ws/tui-gateway-token`;
	expect(personLinkTokenPath({ organizationId, client })).toBe(path);
	expect(matchPersonLinkTokenPath(path)).toEqual({
		kind: 'mint',
		client,
		organizationSegment: organizationId,
	});
	for (const centralWebSocketOrigin of ['wss://central.example.invalid', 'ws://127.0.0.1:9300']) {
		const base = `${centralWebSocketOrigin}/v1/organizations/${organizationId}/ws`;
		expect(centralPersonLinkUrl({ centralWebSocketOrigin, organizationId, client })).toBe(
			`${base}/cli`,
		);
		expect(isDialablePersonLinkUrl({ organizationId, client, url: `${base}/cli` })).toBe(true);
		for (const route of ['web', 'tui-gateway'])
			expect(isDialablePersonLinkUrl({ organizationId, client, url: `${base}/${route}` })).toBe(
				false,
			);
	}
});

it('requires a canonical target only on the gateway, including recovery', (): void => {
	const targetMachineId = '019a3dce-2000-7000-8000-0000000000ab';
	for (const body of [{ targetMachineId }, { targetMachineId, previousAttempt: 'not-opened' }]) {
		expect(tuiGatewayLinkTokenRequestSchema.parse(body)).toEqual(body);
		expect(personLinkTokenRequestSchema.safeParse(body).success).toBe(false);
	}
	for (const body of [
		{},
		{ previousAttempt: 'not-opened' },
		{ targetMachineId: 'garbage' },
		{ targetMachineId: '019a3dce-2000-4000-8000-0000000000ab' },
		{ targetMachineId: targetMachineId.toUpperCase() },
		{ targetMachineId, extra: true },
		{ targetMachineId, previousAttempt: 'refused' },
	])
		expect(tuiGatewayLinkTokenRequestSchema.safeParse(body).success).toBe(false);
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
