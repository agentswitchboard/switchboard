import { expect, it } from 'vitest';

import {
	signInStartupUnavailableResponse,
	type StartupTokenClients,
} from '#sign-in-core/better-auth/startup/startup-unavailable-response';

const tokenUrl = 'https://auth.example.invalid/api/auth/oauth2/token';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const cli = 'fixture-owner-cli';
const router = 'fixture-machine-router';
const enrolled = 'fixture-machine-enrollment';
const both = { ownerFleetCliClientId: cli, machineRouterClientId: router };

type Audience = 'command-line' | 'machine' | 'anyone';

const answers: Readonly<Record<Audience, Readonly<Record<string, unknown>>>> = {
	'command-line': {
		body: { error: 'temporarily_unavailable' },
		'cache-control': 'no-store',
		'retry-after': '5',
		'x-content-type-options': 'nosniff',
		pragma: null,
	},
	machine: {
		body: { error: 'temporarily_unavailable' },
		'cache-control': 'no-store',
		'retry-after': '5',
		'x-content-type-options': null,
		pragma: 'no-cache',
	},
	anyone: {
		body: { error: 'sign-in-unavailable' },
		'cache-control': 'no-store',
		'retry-after': null,
		'x-content-type-options': 'nosniff',
		pragma: null,
	},
};

async function requireAnswer(
	clients: StartupTokenClients,
	request: Request,
	audience: Audience,
): Promise<void> {
	const response = await signInStartupUnavailableResponse({ ...clients, request });
	const header = (name: string): string | null => response.headers.get(name);
	expect(response.status).toBe(503);
	expect({
		body: await response.json(),
		'cache-control': header('cache-control'),
		'retry-after': header('retry-after'),
		'x-content-type-options': header('x-content-type-options'),
		pragma: header('pragma'),
	}).toEqual(answers[audience]);
}

function tokenRequest(
	form: Readonly<Record<string, string>>,
	headers: Readonly<Record<string, string>> = {},
): Request {
	return new Request(tokenUrl, { method: 'POST', headers, body: new URLSearchParams(form) });
}

it.each<readonly [grant: string, client: string, clients: StartupTokenClients, audience: Audience]>(
	[
		['refresh_token', cli, both, 'command-line'],
		[' refresh_token ', cli, both, 'command-line'],
		['refresh_token', enrolled, both, 'machine'],
		[deviceGrant, cli, both, 'command-line'],
		[deviceGrant, router, both, 'machine'],
		[deviceGrant, enrolled, both, 'anyone'],
		['authorization_code', cli, both, 'anyone'],
		['refresh_token', '', both, 'anyone'],
		// A deployment without machine login has no other client that refreshes.
		['refresh_token', enrolled, { ownerFleetCliClientId: cli }, 'anyone'],
		// Nothing is known when the configuration itself could not be read.
		['refresh_token', enrolled, {}, 'command-line'],
		[deviceGrant, cli, {}, 'anyone'],
	],
)('answers a %j request from client %j with %j as for %s', async (grant, client, clients, who) => {
	await requireAnswer(clients, tokenRequest({ grant_type: grant, client_id: client }), who);
});

it('reads the client from Basic credentials when the body names none', async () => {
	const authorization = `Basic ${btoa(`${cli}:fixture`)}`;
	const form = { grant_type: 'refresh_token' };

	await requireAnswer(both, tokenRequest(form, { authorization }), 'command-line');
	await requireAnswer(both, tokenRequest(form, { authorization: 'Basic %' }), 'anyone');
});

it('gives the ordinary answer to every other request, and to a body it cannot read', async () => {
	const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: cli });
	const elsewhere = new Request('https://auth.example.invalid/api/auth/oauth2/revoke', {
		method: 'POST',
		body: form,
	});
	const used = tokenRequest({ grant_type: 'refresh_token', client_id: cli });
	await used.text();
	const broken = new Request(tokenUrl, {
		method: 'POST',
		body: new ReadableStream({
			start(controller): void {
				controller.error(new Error('fixture body fault'));
			},
		}),
		duplex: 'half',
	});

	await requireAnswer(both, new Request(tokenUrl), 'anyone');
	await requireAnswer(both, elsewhere, 'anyone');
	await requireAnswer(both, used, 'anyone');
	await requireAnswer(both, broken, 'anyone');
});
