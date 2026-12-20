import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	epochMillisecondsSchema,
	session,
	user,
	type VaultOAuthCallbackClient,
} from '@agent-collaboration/sign-in-core';
import { afterAll, expect, it, vi } from 'vitest';

import { startNodeSignInHost, type NodeSignInHost } from '#sign-in-host-node/sign-in-node-host';
import {
	signInRunnerSettings,
	settingsWithFixtureSecrets,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

const now = epochMillisecondsSchema.parse(2_208_988_800_000);
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(now);
afterAll(() => vi.useRealTimers());
const issuer = 'http://127.0.0.1:9000';
const callbackPath = '/oauth/connectors/callback';
const personId = '01900000-0000-7000-8000-000000000001';
const validQuery = 'code=opaque-code&state=opaque-state';
async function withHost(
	client: VaultOAuthCallbackClient | undefined,
	run: (host: NodeSignInHost, cookie: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), 'connector-'));
	try {
		const settings = settingsWithFixtureSecrets(signInRunnerSettings({ root, issuer }));
		const started = await startNodeSignInHost({
			settings,
			clock: { now: () => now },
			...(client ? { vaultOAuthCallback: client } : {}),
		});
		if (started.kind !== 'started') throw new Error(started.reason);
		const initialized = await started.host.signingKeyAdmin.initializeEmptyStore({
			opId: '019f0000-0000-7000-8000-000000000003',
		});
		if (initialized.kind !== 'committed') throw new Error('Genesis failed');
		const { host } = started;
		try {
			const db = host.configuration.openDatabase();
			const dates = { createdAt: new Date(now), updatedAt: new Date(now) };
			const token = 'fixture-active-session';
			await db.insert(user).values({
				...dates,
				id: personId,
				name: 'Owner',
				email: 'owner@example.invalid',
				emailVerified: true,
			});
			await db.insert(session).values({
				...dates,
				id: '01900000-0000-7000-8000-000000000002',
				userId: personId,
				token,
				expiresAt: new Date(now + 3600000),
			});
			const signature = createHmac('sha256', settings.secret).update(token).digest('base64');
			await run(host, 'better-auth.session_token=' + encodeURIComponent(token + '.' + signature));
		} finally {
			await host.close();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function call(
	host: NodeSignInHost,
	cookie: string,
	query = validQuery,
	method = 'GET',
): Promise<Response> {
	return new Promise((resolve, reject) => {
		const outgoing = httpRequest(
			new URL(callbackPath + '?' + query, host.address),
			{
				method,
				headers: { host: 'spoofed.invalid', cookie },
				agent: false,
			},
			(incoming) => {
				const headers = new Headers();
				for (const [name, value] of Object.entries(incoming.headers))
					if (typeof value === 'string') headers.set(name, value);
				const chunks: Buffer[] = [];
				incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
				incoming.on('error', reject);
				incoming.on('end', () =>
					resolve(
						new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers }),
					),
				);
			},
		);
		outgoing.on('error', reject);
		outgoing.end();
	});
}
it('checks the live SQLite session, ignores Host, and stops forwarding after revocation', async () => {
	const completeCallback = vi
		.fn<VaultOAuthCallbackClient['completeCallback']>()
		.mockResolvedValue({ ok: true, outcome: 'promoted' });
	await withHost({ completeCallback }, async (host, cookie) => {
		const signedOut = await call(host, '');
		expect(signedOut.status).toBe(303);
		expect(signedOut.headers.get('location')).toBe(issuer + '/sign-in');
		const post = await call(host, cookie, validQuery, 'POST');
		expect(post.status).toBe(405);
		expect(post.headers.get('allow')).toBe('GET');
		const denied = await call(host, cookie, 'error=access_denied&error_description=private');
		expect(denied.status).toBe(303);
		expect(denied.headers.get('location')).toBe(issuer + '/api/auth/error?error=access_denied');
		expect(completeCallback).not.toHaveBeenCalled();
		const connected = await call(host, cookie);
		expect(connected.status).toBe(303);
		expect(connected.headers.get('location')).toBe(issuer + '/owner-ready?connector=connected');
		expect(completeCallback.mock.calls).toEqual([
			[
				{
					code: 'opaque-code',
					state: 'opaque-state',
					sessionPersonId: personId,
					redirectUri: issuer + callbackPath,
				},
			],
		]);
		await host.configuration.openDatabase().delete(session);
		const revoked = await call(host, cookie);
		expect(revoked.headers.get('location')).toBe(issuer + '/sign-in');
		expect(completeCallback).toHaveBeenCalledOnce();
	});
});
it('returns 503 when a signed-in callback has no binding', async () => {
	await withHost(undefined, async (host, cookie) => {
		const response = await call(host, cookie);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: 'connector-callback-unavailable' });
	});
});
it('limits the eleventh callback before forwarding to Vault', async () => {
	const completeCallback = vi
		.fn<VaultOAuthCallbackClient['completeCallback']>()
		.mockResolvedValue({ ok: true, outcome: 'promoted' });
	await withHost({ completeCallback }, async (host, cookie) => {
		const admitted = await Promise.all(Array.from({ length: 10 }, () => call(host, cookie)));
		for (const response of admitted) expect(response.status).toBe(303);
		const limited = await call(host, cookie);
		expect(limited.status).toBe(429);
		expect(limited.headers.get('referrer-policy')).toBe('no-referrer');
		expect(limited.headers.get('retry-after')).toBe('60');
		expect(completeCallback).toHaveBeenCalledTimes(10);
	});
});
