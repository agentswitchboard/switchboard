import { isDeepStrictEqual } from 'node:util';

import type { WorkerOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import {
	startLocalAuthHarness,
	type WorkerEnvironmentBinding,
} from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { signInPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
const callbackPath = '/oauth/connectors/callback';
const peerName = 'connector-vault-peer';
const ceremonyId = '01900000-0000-7000-8000-000000000092';
const code = 'fixture-callback-code';
const state = 'fixture-opaque-state';
const query = new URLSearchParams({ code, state }).toString();
const unavailable = { status: 503, error: 'connector-callback-unavailable' } as const;
const errorPath = '/api/auth/error?error=';

// Keep the control endpoint on the peer. Only Service Binding RPC can record a callback.
const peerSource = `
import { WorkerEntrypoint } from 'cloudflare:workers';
const calls = [];
let reply;
export class VaultOAuth extends WorkerEntrypoint {
	async completeCallback(request) {
		calls.push(structuredClone(request));
		return reply;
	}
}
export default {
	async fetch(request) {
		if (request.method === 'POST') {
			reply = await request.json();
			return new Response(null, { status: 204 });
		}
		return Response.json(calls);
	}
};`;

const peer = {
	config: {
		type: 'worker',
		name: peerName,
		compatibilityDate: '2026-08-15',
		manifest: {
			mainModule: 'vault-peer.mjs',
			modules: { 'vault-peer.mjs': { type: 'esm', contents: peerSource } },
		},
	},
} satisfies WorkerOptions;
const binding = {
	type: 'worker',
	workerName: peerName,
	exportName: 'VaultOAuth',
} satisfies WorkerEnvironmentBinding;

type ExpectedResponse =
	| { readonly status: 303; readonly path: string }
	| { readonly status: 400 | 405 | 503; readonly error: string };

async function visit(harness: Harness, expected: ExpectedResponse, search = query): Promise<void> {
	const worker = await harness.miniflare.getWorker('sign-in');
	const url = new URL(callbackPath, harness.issuer);
	url.hostname = 'localhost';
	url.search = search;
	const cookie = harness.cookie();
	const response = await worker.fetch(url, {
		method: expected.status === 405 ? 'POST' : 'GET',
		headers: {
			host: 'spoofed.invalid',
			'cf-connecting-ip': '203.0.113.7',
			...(cookie ? { cookie } : {}),
		},
		redirect: 'manual',
	});
	expect(response.status).toBe(expected.status);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(response.headers.has('set-cookie')).toBe(false);
	const body = await response.text();
	const surface = JSON.stringify([...response.headers]) + body;
	const privateValues = [
		code,
		state,
		'private-description',
		...cookie.split('; ').map((pair) => pair.slice(pair.indexOf('=') + 1)),
	];
	expect(privateValues.some((value) => value.length > 0 && surface.includes(value))).toBe(false);
	if (expected.status === 303) {
		expect(response.headers.get('location')).toBe(harness.issuer + expected.path);
		expect(body).toBe('');
	} else {
		expect(response.headers.has('location')).toBe(false);
		expect(JSON.parse(body)).toEqual({ error: expected.error });
		if (expected.status === 405) expect(response.headers.get('allow')).toBe('GET');
	}
}

async function signIn(harness: Harness): Promise<string> {
	const personId = await signInPeopleBrowser({ harness, email: 'owner@example.invalid' });
	const current = await readCurrentBrowserSession({
		cookie: harness.cookie(),
		database: harness.database,
	});
	expect(current.personId).toBe(personId);
	return personId;
}

async function readCalls(harness: Harness): Promise<unknown[]> {
	const vault = await harness.miniflare.getWorker(peerName);
	const response = await vault.fetch(new URL('/calls', harness.issuer));
	expect(response.status).toBe(200);
	return z.array(z.unknown()).parse(await response.json());
}

async function withWorker(
	bound: boolean,
	exercise: (harness: Harness) => Promise<void>,
): Promise<void> {
	const harness = await startLocalAuthHarness({
		host: 'cloudflare',
		turnstileSecret: 'published-test',
		...(bound ? { vaultOAuth: { peer, binding } } : {}),
	});
	try {
		expect(harness.signInHost).toBe('cloudflare');
		await exercise(harness);
	} finally {
		await harness.close();
	}
	expect(harness.teardownObservations).toContainEqual({ kind: 'dispose-ended' });
	expect(harness.teardownObservations).toContainEqual({ kind: 'http-cleanup-ended' });
}

it('rejects signed-out, wrong-method, provider and malformed callbacks before RPC', async () => {
	await withWorker(true, async (harness) => {
		await visit(harness, { status: 303, path: '/sign-in' });
		await signIn(harness);
		await visit(harness, { status: 405, error: 'method-not-allowed' });
		await visit(harness, { status: 303, path: errorPath + 'access_denied' }, 'error=access_denied');
		await visit(
			harness,
			{ status: 303, path: errorPath + 'oauth_provider_error' },
			query + '&error=%3Cscript%3E&error_description=private-description',
		);
		const invalid = { status: 400, error: 'invalid-callback' } as const;
		await visit(harness, invalid, 'state=' + state);
		await visit(harness, invalid, 'code=' + code);
		await visit(harness, invalid, query + '&code=again');
		await visit(harness, invalid, query + '&state=again');
		expect(await readCalls(harness)).toEqual([]);
	});
});

it('forwards exactly the D1 session person and configured redirect over VAULT_OAUTH', async () => {
	await withWorker(true, async (harness) => {
		const sessionPersonId = await signIn(harness);
		const vault = await harness.miniflare.getWorker(peerName);
		const expected = { code, state, sessionPersonId, redirectUri: harness.issuer + callbackPath };
		let count = 0;
		async function check(reply: unknown, result: ExpectedResponse): Promise<void> {
			const configured = await vault.fetch(new URL('/control', harness.issuer), {
				method: 'POST',
				body: JSON.stringify(reply),
			});
			expect(configured.status).toBe(204);
			await visit(harness, result);
			const calls = await readCalls(harness);
			count += 1;
			expect(calls.length).toBe(count);
			expect(isDeepStrictEqual(calls.at(-1), expected)).toBe(true);
		}
		await check(
			{ ok: true, outcome: 'promoted' },
			{ status: 303, path: '/owner-ready?connector=connected' },
		);
		await check(
			{ ok: true, outcome: 'superseded_no_op' },
			{ status: 303, path: errorPath + 'connector_superseded' },
		);
		await check(
			{ ok: false, reason: 'central_sync_pending', ceremonyId },
			{ status: 303, path: '/owner-ready?connector=pending' },
		);
		await check(
			{ ok: false, reason: 'person_mismatch' },
			{ status: 303, path: errorPath + 'connector_person_mismatch' },
		);
		await check(
			{ ok: false, reason: 'replayed_or_unknown' },
			{ status: 303, path: errorPath + 'connector_state_replayed' },
		);
		await check(
			{ ok: false, reason: 'vault_boot_refused', bootRefusal: 'floor_key_missing' },
			unavailable,
		);
		await check({ ok: false, reason: 'invalid_allowed_hosts' }, unavailable);
		await check({ ok: true, outcome: 'promoted', extra: 1 }, unavailable);
	});
});

it('fails closed for a live D1 session when VAULT_OAUTH is absent', async () => {
	await withWorker(false, async (harness) => {
		await signIn(harness);
		await visit(harness, unavailable);
	});
});
