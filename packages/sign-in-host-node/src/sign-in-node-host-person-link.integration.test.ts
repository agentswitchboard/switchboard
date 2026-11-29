import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as sendHttpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

import { epochMillisecondsSchema } from '@agent-collaboration/sign-in-core';
import { afterAll, expect, it, vi } from 'vitest';

import { startNodeSignInHost } from '#sign-in-host-node/sign-in-node-host';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(2_208_988_800_000);
afterAll(() => vi.useRealTimers());

const issuer = 'http://localhost:9000';
const organizationId = '11111111-1111-7111-8111-111111111111';

function upgradeThroughHost(props: {
	readonly address: URL;
	readonly headers: Readonly<Record<string, string>>;
}): Promise<{ readonly status: number; readonly body: string }> {
	return new Promise((resolveAnswer, rejectAnswer): void => {
		const outgoing = sendHttpRequest({
			host: props.address.hostname,
			port: Number(props.address.port),
			path: `/api/fleet/person-link/${organizationId}`,
			agent: false,
			headers: {
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
				'sec-websocket-version': '13',
				...props.headers,
			},
		});
		outgoing.once('upgrade', (): void => rejectAnswer(new Error('Expected a refusal, got 101')));
		outgoing.once('response', (answer): void => {
			let body = '';
			answer.setEncoding('utf8');
			answer.on('data', (chunk: string): void => {
				body += chunk;
			});
			answer.once('end', (): void => resolveAnswer({ status: answer.statusCode ?? 0, body }));
		});
		outgoing.once('error', rejectAnswer);
		outgoing.end();
	});
}

it('the real host refuses an unadmitted person-link upgrade on the raw socket before central sees it', async (): Promise<void> => {
	// Arrange: central on its private socket, counting every upgrade that reaches it.
	const stateDirectory = await mkdtemp(path.join(tmpdir(), '2026-11-sign-in-node-person-link-'));
	await chmod(stateDirectory, 0o700);
	const centralSocketPath = path.join(stateDirectory, 'central.sock');
	const centralUpgrades: string[] = [];
	const central = createServer((_request, response): void => {
		response.writeHead(503).end();
	});
	central.on('upgrade', (request, socket): void => {
		centralUpgrades.push(request.url ?? '');
		socket.destroy();
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		central.once('error', rejectListen);
		central.listen(centralSocketPath, resolveListen);
	});
	const started = await startNodeSignInHost({
		settings: {
			stateDirectory,
			centralSocketPath,
			port: 0,
			configuration: {
				issuer,
				turnstile: { kind: 'local', siteKey: 'fixture-site-key' },
				mode: 'private',
				ownerEmail: 'owner@example.invalid',
				toolPortalOrigin: 'https://portal.invalid',
				managementAudience: 'https://portal.invalid/management',
				centralIdentityAudience: 'https://central.example.invalid/identity',
				centralAdminAudience: 'https://central.example.invalid/admin',
				centralPersonLinkAudience: 'https://central.example.invalid/person-link',
				centralPublicOrigin: 'https://central.example.invalid',
				adminPageClientId: 'admin-page-local',
				ownerFleetCliClientId: 'owner-fleet-cli-local',
				organizationStatementLifetimeSeconds: 10_368_000,
				organizationIds: [organizationId],
				ownerCliClientId: 'owner-cli-local',
				ownerCliRedirectUri: 'http://127.0.0.1/callback',
			},
			secret: 'test-only-secret-'.repeat(3),
			google: { clientId: 'google-test', clientSecret: 'google-secret' },
			github: { clientId: 'github-test', clientSecret: 'github-secret' },
		},
		clock: { now: () => epochMillisecondsSchema.parse(2_208_988_800_000) },
		output: new Writable({
			write(_chunk, _encoding, callback): void {
				callback();
			},
		}),
	});
	if (started.kind !== 'started') throw new Error(`Host setup failed: ${started.reason}`);
	try {
		// Act: a browser naming a session that does not exist, and a caller with no credential.
		const unknownSession = await upgradeThroughHost({
			address: started.host.address,
			headers: { cookie: 'better-auth.session_token=not-a-session', origin: issuer },
		});
		const noCredential = await upgradeThroughHost({ address: started.host.address, headers: {} });

		// Assert: the shared decision's refusals arrive as HTTP/1.1 answers; central saw no upgrade.
		expect(unknownSession).toEqual({ status: 401, body: '{"error":"session-required"}' });
		expect(noCredential).toEqual({ status: 401, body: '{"error":"credential-missing"}' });
		expect(centralUpgrades).toEqual([]);
	} finally {
		await started.host.close();
		await new Promise<void>((resolveClose): void => {
			central.close((): void => resolveClose());
			central.closeAllConnections();
		});
		await rm(stateDirectory, { recursive: true, force: true });
	}
});
