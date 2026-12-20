import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	uuid7Schema,
	mcpPortalTokenAnswerSchema,
	mcpPortalTokenPath,
} from '@agent-collaboration/sign-in-core';
import { it, expect } from 'vitest';
import { z } from 'zod';

import { initializePairSigningKeys } from '#sign-in-host-node/pair/initialize-pair-signing-keys';
import {
	apiKey,
	ring,
	vaultEnvironment,
	workspaceId,
	startProviderPeers,
	beginCeremony,
	startCentralStandIn,
} from '#sign-in-host-node/test-fixtures/self-hosted-peers';
import {
	enrollLoopbackOwner,
	binaries,
	loopbackPorts,
	loopbackSettings,
} from '#sign-in-host-node/test-fixtures/self-hosted-profile';
import { startPairProcess } from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import { fixtureSecrets } from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';
import {
	issuePairOwner,
	pairOwnerJson,
} from '#sign-in-host-node/test-fixtures/tokio-pair-person-client';
import { createNodeVaultOAuthUnixClient } from '#sign-in-host-node/vault-oauth-unix-client';

import { makeGoldenRequest } from '../../composer-proxy/src/eval/golden-intent-builders.js';
import { SwitchboardTaskStreamFrameSchema } from '../../switchboard-auth-ui/dist/catalog.js';
import { postPortalRequest } from '../../tool-host-cloudflare/src/mcp-portal-worker/mcp-portal-wire-test-fixture.js';

const privateRing = JSON.stringify(ring);
function checkRedaction(output: string): void {
	expect(
		[apiKey, fixtureSecrets.secret, ...ring.keys.map((key) => key.keyBase64Url)].some((secret) =>
			output.includes(secret),
		),
	).toBe(false);
}

async function cli(args: string[], code: number, expected: string): Promise<void> {
	const result = await new Promise<{ code: number; stdout: string; stderr: string }>(
		(resolve, reject) => {
			execFile(
				process.execPath,
				args,
				{ env: { OPENROUTER_API_KEY: apiKey }, timeout: 8000, killSignal: 'SIGKILL' },
				(error, stdout, stderr): void => {
					if (error?.killed || error?.signal)
						return reject(new Error('CLI terminated before a normal exit'));
					const exitCode = error === null ? 0 : error.code;
					if (typeof exitCode !== 'number')
						return reject(new Error('CLI did not report an exit code'));
					resolve({ code: exitCode, stdout, stderr });
				},
			);
		},
	);
	checkRedaction(result.stdout + result.stderr);
	expect(result.code).toBe(code);
	if (code === 0) {
		expect(result.stderr).toBe('');
		expect(result.stdout).toContain(expected);
	} else {
		expect(result.stdout).toBe('');
		expect(result.stderr.trim().split('\n')).toHaveLength(1);
		expect(JSON.parse(result.stderr)).toMatchObject({ error: expected, paths: expect.any(Array) });
	}
}

it('rejects a CLI that prints help but dies before a clean exit', async () => {
	await expect(
		cli(
			['-e', "process.stdout.write('Usage', () => process.kill(process.pid, 'SIGTERM'))"],
			0,
			'Usage',
		),
	).rejects.toThrow('CLI terminated before a normal exit');
});

it('advertises both tool modes and both serve commands without credentials', async () => {
	await Promise.all([
		cli([binaries.portal, 'portal', '--help'], 0, 'portal --config'),
		cli([binaries.portal, '-h'], 0, 'tool-host-node <configuration.jsonc>'),
		cli([binaries.signIn, '--help'], 0, 'serve --config'),
		cli([binaries.composer, '--help'], 0, 'serve --socket'),
	]);
});

it('rejects unsafe directories, public rings and inline secrets before readiness', async () => {
	const root = await mkdtemp(join(tmpdir(), 'refuse-'));
	try {
		const shared = join(root, 'shared');
		await mkdir(shared);
		await chmod(shared, 0o755);
		const unsafe = join(shared, 'peer.sock');
		const rootKeyRingFile = join(root, 'ring');
		await writeFile(rootKeyRingFile, privateRing);
		await chmod(rootKeyRingFile, 0o644);
		const settings = {
			vaultEnvironment,
			rootKeyRingFile,
			vaultDirectory: join(root, 'vault'),
			centralSocketPath: join(root, 'central.sock'),
			port: 0,
		};
		const signInConfig = join(root, 'sign-in.jsonc');
		const signIn = loopbackSettings({
			root,
			port: 0,
			centralPort: 9001,
			portalOrigin: 'http://127.0.0.1:9002',
		});
		await writeFile(signIn.secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
		await writeFile(signInConfig, JSON.stringify({ ...signIn, composerProxySocketPath: unsafe }));
		const portalRefusal = async (patch: object, index: number): Promise<void> => {
			const path = join(root, 'config' + index);
			await writeFile(path, JSON.stringify({ ...settings, ...patch }), { mode: 0o600 });
			await cli([binaries.portal, 'portal', '--config', path], 2, 'invalid-configuration');
		};
		await Promise.all([
			cli(
				[binaries.signIn, 'serve', '--config', signInConfig],
				2,
				'composer-proxy-socket-directory-refused',
			),
			cli([binaries.composer, 'serve', '--socket', unsafe], 2, 'socket-directory-refused'),
			cli([binaries.portal, rootKeyRingFile], 2, 'invalid-configuration'),
			portalRefusal({}, 0),
		]);
		await chmod(rootKeyRingFile, 0o600);
		await Promise.all(
			[
				{ centralSocketPath: unsafe },
				{ centralSocketPath: join(root, 'missing', 'central.sock') },
				{ rootKeyRingJson: privateRing },
			].map(portalRefusal),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it('joins three Node CLIs through a local Central stand-in, controlled OAuth, MCP and OpenRouter peers', async () => {
	const root = await mkdtemp(join(tmpdir(), 'stack-'));
	const resources = new AsyncDisposableStack();
	const children: ReturnType<typeof startPairProcess>[] = [];
	function launch(
		args: string[],
		env: NodeJS.ProcessEnv = {},
	): ReturnType<typeof startPairProcess> {
		const child = startPairProcess(process.execPath, args, env);
		children.push(child);
		return child;
	}
	try {
		const centralSocketPath = join(root, 'signin.sock');
		const composerProxySocketPath = join(root, 'composer.sock');
		const vaultOAuthSocketPath = join(root, 'vault-oauth.sock');
		const rootKeyRingFile = join(root, 'ring');
		const vaultDirectory = join(root, 'vault');
		const central = await startCentralStandIn(centralSocketPath, resources);
		const peers = await startProviderPeers(resources);
		const ports = await loopbackPorts();
		const issuer = 'http://127.0.0.1:' + ports.port;
		const portalFile = join(root, 'portal.jsonc');
		await writeFile(rootKeyRingFile, privateRing, { mode: 0o600 });
		await writeFile(
			portalFile,
			JSON.stringify({
				port: 0,
				centralSocketPath,
				vaultDirectory,
				rootKeyRingFile,
				vaultEnvironment,
				vaultOAuthSocketPath,
				callerAuth: { issuer, jwksUrl: issuer + '/api/auth/jwks' },
			}),
		);
		const composer = launch([binaries.composer, 'serve', '--socket', composerProxySocketPath], {
			OPENROUTER_API_KEY: apiKey,
			COMPOSER_UPSTREAM_URL: peers.composeOrigin,
		});
		const portal = launch(
			[
				'--import',
				new URL('./test-fixtures/portal-loopback-peers.mjs', import.meta.url).href,
				binaries.portal,
				'portal',
				'--config',
				portalFile,
			],
			{
				SMOKE_IDENTITY_PORT: String(peers.identityPort),
				SMOKE_MCP_PORT: new URL(peers.upstream.origin).port,
			},
		);
		expect(JSON.parse(await composer.waitForLine('{'))).toEqual({
			event: 'ready',
			kind: 'composer-proxy',
			socketPath: composerProxySocketPath,
		});
		const { origin } = z
			.strictObject({
				event: z.literal('ready'),
				kind: z.literal('mcp-portal'),
				origin: z.url(),
				vaultOAuthSocketPath: z.literal(vaultOAuthSocketPath),
			})
			.parse(JSON.parse(await portal.waitForLine('{')));
		const config = join(root, 'sign-in.jsonc');
		const settings = loopbackSettings({ ...ports, root, portalOrigin: origin });
		await writeFile(settings.secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
		const startSignIn = async (enabled: boolean): Promise<ReturnType<typeof startPairProcess>> => {
			await writeFile(
				config,
				JSON.stringify({ ...settings, ...(enabled ? { composerProxySocketPath } : {}) }),
			);
			await initializePairSigningKeys(config, '019f0000-0000-7000-8000-000000000003');
			const child = launch([binaries.signIn, 'serve', '--config', config]);
			expect(await child.waitForLine('sign-in listening: ')).toContain(issuer);
			return child;
		};
		const signIn = await startSignIn(true);
		await Promise.all(
			[centralSocketPath, composerProxySocketPath, vaultOAuthSocketPath].map(async (path) => {
				const stat = await lstat(path);
				expect(stat.isSocket()).toBe(true);
				expect(stat.mode & 0o777).toBe(0o600);
			}),
		);
		expect((await lstat(join(settings.stateDirectory, 'sign-in.sqlite'))).mode & 0o777).toBe(0o600);
		await Promise.all(
			['/api/auth/jwks', '/.well-known/fleet-login', '/sign-in'].map(async (path) => {
				const reply = await fetch(issuer + path, { redirect: 'manual' });
				expect(reply.status, path).toBe(200);
				await reply.body?.cancel();
			}),
		);
		const redirect = await fetch(issuer + '/approvals', { redirect: 'manual' });
		expect(redirect.status).toBe(303);
		expect(new URL(redirect.headers.get('location') ?? '', issuer).pathname).toBe('/sign-in');
		expect(
			(await fetch(origin + '/workspaces/' + workspaceId + '/mcp', { method: 'POST' })).status,
		).toBe(401);
		const initial = await issuePairOwner(issuer);
		await enrollLoopbackOwner(issuer, initial.cookie, settings.configuration.ownerEmail);
		const creating = await issuePairOwner(issuer);
		const created = await pairOwnerJson(issuer, creating.cookie, '/api/auth/organization/create', {
			name: 'Node smoke',
			slug: 'node-smoke',
		});
		expect(created.status).toBe(200);
		const { cookie, organizationId } = await issuePairOwner(issuer);
		if (!organizationId) throw new Error('Missing active organization');
		const compose = (): Promise<Response> =>
			fetch(issuer + '/api/ui/compose', {
				method: 'POST',
				headers: { origin: issuer, cookie, 'content-type': 'application/json' },
				body: JSON.stringify(makeGoldenRequest(1, 'Show status')),
				signal: AbortSignal.timeout(4000),
			});
		const reply = await compose();
		if (!reply.ok)
			throw new Error(
				'compose ' +
					reply.status +
					' ' +
					z.object({ error: z.string() }).parse(await reply.json()).error,
			);
		expect(reply.status).toBe(200);
		expect(reply.headers.get('content-type')).toContain('application/x-ndjson');
		if (!reply.body) throw new Error('Missing stream');
		const reader = reply.body.getReader();
		const first = await reader.read();
		expect(first.value?.byteLength).toBeGreaterThan(0);
		peers.finish();
		const decoder = new TextDecoder();
		let data = decoder.decode(first.value, { stream: true });
		async function readRemaining(): Promise<void> {
			const chunk = await reader.read();
			if (chunk.done) {
				data += decoder.decode();
				return;
			}
			data += decoder.decode(chunk.value, { stream: true });
			await readRemaining();
		}
		await readRemaining();
		const frames = data
			.trim()
			.split('\n')
			.map((line) => SwitchboardTaskStreamFrameSchema.parse(JSON.parse(line)));
		expect(frames[0]?.type).toBe('root');
		expect(frames.at(-1)?.type).toBe('done');
		expect(data).toContain('Smoke detail');
		const ceremony = await beginCeremony(vaultDirectory, organizationId, central);
		expect(
			await createNodeVaultOAuthUnixClient(vaultOAuthSocketPath).completeCallback({
				...ceremony,
				sessionPersonId: uuid7Schema.parse(ceremony.sessionPersonId),
			}),
		).toMatchObject({ ok: true, outcome: 'promoted' });
		const mint = await fetch(issuer + mcpPortalTokenPath({ organizationId, workspaceId }), {
			method: 'POST',
			headers: {
				origin: issuer,
				cookie,
				'sec-fetch-site': 'same-origin',
				'content-type': 'application/json',
			},
			body: '{}',
		});
		if (!mint.ok)
			throw new Error(
				'Mint refused: ' + z.object({ error: z.string() }).parse(await mint.json()).error,
			);
		const { token } = mcpPortalTokenAnswerSchema.parse(await mint.json());
		const call = await postPortalRequest({
			origin,
			workspaceId,
			bearerToken: token,
			method: 'tools/call',
			query: '?tools=direct',
			params: { name: 'linear__create_issue', arguments: { title: 'Bug' } },
		});
		expect(await call.text()).toContain('created LIN-7');
		expect(central.requests.map((entry) => entry.body.call.operation)).toEqual([
			'evaluateAndStart',
			'settleOperation',
		]);
		expect(peers.upstream.requests).toHaveLength(1);
		expect(peers.upstream.requests[0]?.authorization === 'Bearer fixture-access').toBe(true);
		expect(await signIn.stop()).toEqual({ code: 0, signal: null });
		await startSignIn(false);
		const disabled = await compose();
		expect(disabled.status).toBe(503);
		expect(await disabled.json()).toMatchObject({ error: 'composer-proxy-unavailable' });
	} finally {
		try {
			const exits = await Promise.all(children.map((child) => child.stop()));
			await resources.disposeAsync();
			children.forEach((child) => checkRedaction(child.stderrLines.join('\n')));
			expect(exits.every((exit) => exit.code === 0 && exit.signal === null)).toBe(true);
			expect((await readdir(root)).filter((file) => file.endsWith('.sock'))).toEqual([]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}
}, 15000);
