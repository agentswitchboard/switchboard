import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { stagingVerificationOwnerSessionPath } from '@agent-collaboration/sign-in-core';
import { stagingVerificationOwnerSessionSchema } from '@agent-collaboration/sign-in-core/better-auth';
import { afterEach, beforeEach, expect, it } from 'vitest';

import {
	signInRunnerExecutable,
	startPairProcess,
	type ProcessExit,
} from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import {
	fixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';
import { pairHttp } from '#sign-in-host-node/test-fixtures/tokio-pair-person-client';

let root: string;
let config: string;
let secretsFile: string;
const runner = fileURLToPath(signInRunnerExecutable);

async function writeSettings(settings: ReturnType<typeof signInRunnerSettings>): Promise<void> {
	await writeFile(config, JSON.stringify({ ...settings, secretsFile }));
}

beforeEach(async (): Promise<void> => {
	root = await mkdtemp(join(tmpdir(), 'signin-runner-'));
	config = join(root, 'sign-in.jsonc');
	secretsFile = join(root, 'secrets.json');
	await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
	await writeSettings(signInRunnerSettings({ root }));
});

afterEach(async (): Promise<void> => {
	await rm(root, { recursive: true, force: true });
});

async function expectFailure(
	error: string,
	paths: readonly (readonly string[])[],
	exitCode = 2,
	args: readonly string[] = ['serve', '--config', config],
): Promise<void> {
	const result = await new Promise<{
		readonly code: unknown;
		readonly stdout: string;
		readonly stderr: string;
	}>((resolve, reject) => {
		execFile(
			process.execPath,
			[runner, ...args],
			{ timeout: 8_000, killSignal: 'SIGKILL' },
			(failure, stdout, stderr): void => {
				if (failure?.killed === true)
					return reject(new Error('Runner failed to exit before its deadline'));
				resolve({ code: failure?.code ?? 0, stdout, stderr });
			},
		);
	});
	// Check before comparing the diagnostic, so assertion output cannot print a planted secret.
	expect(result.stdout.includes(fixtureSecrets.secret)).toBe(false);
	expect(result.stderr.includes(fixtureSecrets.secret)).toBe(false);
	expect(result).toEqual({
		code: exitCode,
		stdout: '',
		stderr: `${JSON.stringify({ error, paths })}\n`,
	});
}

it('reports usage, loader and host schema failures with redacted diagnostics and exit 2', async (): Promise<void> => {
	await expectFailure('invalid-arguments', [], 2, [fixtureSecrets.secret]);
	await writeFile(config, `{ "port": "${fixtureSecrets.secret}"`);
	await expectFailure('config-file-refused', []);
	await writeFile(config, JSON.stringify({ secret: fixtureSecrets.secret, secretsFile }));
	await expectFailure('config-contains-secret', [['secret']]);
	await writeSettings(signInRunnerSettings({ root }));
	await chmod(secretsFile, 0o644);
	await expectFailure('secrets-file-refused', []);
	await chmod(secretsFile, 0o600);
	await writeFile(secretsFile, JSON.stringify({ ...fixtureSecrets, extra: fixtureSecrets.secret }));
	await expectFailure('secrets-file-refused', [[]]);
	await writeFile(secretsFile, JSON.stringify(fixtureSecrets));
	await writeFile(
		config,
		JSON.stringify({ ...signInRunnerSettings({ root }), secretsFile, port: fixtureSecrets.secret }),
	);
	await expectFailure('invalid-configuration', [['port']]);
	const settings = signInRunnerSettings({ root });
	await writeSettings({
		...settings,
		configuration: {
			...settings.configuration,
			toolPortalOrigin: `https://portal.example.invalid/${fixtureSecrets.secret}`,
		},
	});
	await expectFailure('invalid-configuration', []);
});

it('refuses Turnstile off on a production-shaped issuer at load', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	await writeSettings({
		...settings,
		configuration: {
			...settings.configuration,
			issuer: 'https://auth.example.invalid',
			turnstile: { kind: 'disabled-for-staging' },
		},
	});
	await expectFailure('invalid-configuration', [['configuration', 'turnstile', 'kind']]);
});

const accidentalSecrets = [
	['a valid secret', fixtureSecrets.stagingVerificationSecret],
	['an empty secret', ''],
	['a short secret', 'short-fixture'],
	['a non-text secret', 123],
] as const;

it.each(
	['https://auth.getagentswitchboard.com', 'https://auth.getagentswitchboard.dev'].flatMap(
		(issuer) => accidentalSecrets.map(([label, supplied]) => [label, issuer, supplied] as const),
	),
)(
	'refuses %s at CLI startup on %s without the entry enabled',
	async (_case, issuer, stagingVerificationSecret): Promise<void> => {
		const settings = signInRunnerSettings({ root, issuer });
		await writeSettings({
			...settings,
			configuration: {
				...settings.configuration,
				turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
			},
		});
		await writeFile(secretsFile, JSON.stringify({ ...fixtureSecrets, stagingVerificationSecret }));
		await expectFailure('invalid-configuration', [['stagingVerificationSecret']]);
	},
);

it('refuses a configured Turnstile secret alongside the off mode at load', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	await writeSettings({
		...settings,
		configuration: { ...settings.configuration, turnstile: { kind: 'disabled-for-staging' } },
	});
	await writeFile(
		secretsFile,
		JSON.stringify({ ...fixtureSecrets, turnstileSecretKey: 'test-only-secret' }),
	);
	await expectFailure('invalid-configuration', [['turnstileSecretKey']]);
});

it('refuses symlinked and FIFO secrets files without blocking', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	const linkedSecrets = join(root, 'linked-secrets.json');
	await symlink(secretsFile, linkedSecrets);
	await writeFile(config, JSON.stringify({ ...settings, secretsFile: linkedSecrets }));
	await expectFailure('secrets-file-refused', []);

	const fifoSecrets = join(root, 'fifo-secrets.json');
	await promisify(execFile)('mkfifo', ['-m', '600', fifoSecrets], {
		timeout: 8_000,
		killSignal: 'SIGKILL',
	});
	await writeFile(config, JSON.stringify({ ...settings, secretsFile: fifoSecrets }));
	await expectFailure('secrets-file-refused', []);
});

it('maps the startup guards to exit 2 and storage and listener failures to exit 1', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	await writeSettings({ ...settings, centralSocketPath: join(root, 'missing', 'signin.sock') });
	await expectFailure('central-socket-directory-refused', [['centralSocketPath']]);
	await writeFile(settings.stateDirectory, 'not a directory');
	await writeSettings(settings);
	await expectFailure('database-error', [], 1);
	await rm(settings.stateDirectory);

	const occupied = createServer();
	await new Promise<void>((resolve, reject) => {
		occupied.once('error', reject);
		occupied.listen(0, '127.0.0.1', resolve);
	});
	try {
		const address = occupied.address();
		if (address === null || typeof address === 'string') throw new Error('Expected a TCP listener');
		await writeSettings({ ...settings, port: address.port });
		await expectFailure('listener-error', [], 1);
	} finally {
		await new Promise<void>((resolve) => {
			occupied.close((): void => resolve());
		});
	}
	await writeSettings(signInRunnerSettings({ root, issuer: 'http://localhost:9000' }));
	await expectFailure('passkey-relying-party-changed', []);
});

it.each(['SIGTERM', 'SIGINT'] as const)(
	'runs the built executable and closes on %s',
	async (signal): Promise<void> => {
		const child = startPairProcess(runner, ['serve', '--config', config]);
		try {
			const ready = await child.waitForLine('sign-in listening: ');
			expect(ready).toMatch(
				/^sign-in listening: http:\/\/127\.0\.0\.1:\d+ \(central socket .+\)$/u,
			);
			expect(ready.includes(fixtureSecrets.secret)).toBe(false);
		} finally {
			expect(await child.stop(signal)).toEqual({ code: 0, signal: null });
		}
	},
);

it('exits 1 on a second signal while close awaits the final telemetry export', async (): Promise<void> => {
	const shutdownExport = Promise.withResolvers<void>();
	const collector = createHttpServer((request, response): void => {
		request.setEncoding('utf8');
		let body = '';
		request.on('data', (chunk: string): void => {
			body += chunk;
		});
		request.once('end', (): void => {
			if (
				request.method === 'POST' &&
				request.url === '/v1/logs' &&
				body.includes('listener-stopped')
			) {
				// This export is emitted inside close(). Withhold its response until the child exits.
				shutdownExport.resolve();
				return;
			}
			response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
		});
	});
	await new Promise<void>((resolve, reject) => {
		collector.once('error', reject);
		collector.listen(0, '127.0.0.1', resolve);
	});
	let child: ReturnType<typeof startPairProcess> | undefined;
	let firstStop: Promise<ProcessExit> | undefined;
	try {
		const address = collector.address();
		if (address === null || typeof address === 'string') throw new Error('Collector did not bind');
		await writeSettings({
			...signInRunnerSettings({ root }),
			otlpEndpoint: `http://127.0.0.1:${address.port}`,
		});
		child = startPairProcess(runner, ['serve', '--config', config], {
			PATH: process.env.PATH,
			OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
			OTEL_EXPORTER_OTLP_LOGS_COMPRESSION: 'none',
		});
		await child.waitForLine('sign-in listening: ');
		firstStop = child.stop('SIGTERM');
		await Promise.race([
			shutdownExport.promise,
			firstStop.then(({ code, signal }): never => {
				throw new Error(`Runner exited (${code ?? signal}) before exporting listener-stopped`);
			}),
		]);

		expect(await child.stop('SIGINT')).toEqual({ code: 1, signal: null });
	} finally {
		await new Promise<void>((resolve) => {
			collector.close((): void => resolve());
			collector.closeAllConnections();
		});
		await (firstStop ?? child?.stop());
	}
});

it('refuses a shared Vault socket directory before opening storage', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	const shared = join(root, 'shared');
	await mkdir(shared);
	await chmod(shared, 0o755);
	await writeSettings({ ...settings, vaultOAuthSocketPath: 'relative.sock' });
	await expectFailure('invalid-configuration', [['vaultOAuthSocketPath']]);
	await writeFile(settings.stateDirectory, 'not a directory');
	await writeSettings({ ...settings, vaultOAuthSocketPath: join(shared, 'vault.sock') });
	await expectFailure('vault-oauth-socket-directory-refused', [['vaultOAuthSocketPath']]);
});

it.each([true, false])(
	'serves a signed-in callback with Vault socket configured=%s',
	async (configured) => {
		const settings = signInRunnerSettings({ root });
		const socketPath = join(root, 'vault.sock');
		const issuer = 'http://127.0.0.1:9000';
		await writeSettings({
			...settings,
			...(configured ? { vaultOAuthSocketPath: socketPath } : {}),
			configuration: {
				...settings.configuration,
				issuer,
				stagingVerificationEntry: { kind: 'enabled' },
			},
		});
		const calls: unknown[] = [];
		const peer = createHttpServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', (chunk: Buffer) => chunks.push(chunk));
			request.on('end', () => {
				calls.push({
					method: request.method,
					path: request.url,
					contentType: request.headers['content-type'],
					body: JSON.parse(Buffer.concat(chunks).toString()),
				});
				response.end(JSON.stringify({ ok: true, outcome: 'promoted' }));
			});
		});
		await new Promise<void>((resolve, reject) => {
			peer.once('error', reject);
			peer.listen(socketPath, resolve);
		});
		const child = startPairProcess(runner, ['serve', '--config', config]);
		try {
			const ready = await child.waitForLine('sign-in listening: ');
			const origin = ready.split(' ')[2];
			if (!origin) throw new Error('Missing sign-in origin');
			const host = new URL(issuer).host;
			const entry = await pairHttp(new URL(stagingVerificationOwnerSessionPath, origin), {
				method: 'POST',
				headers: {
					host,
					authorization: 'Bearer ' + fixtureSecrets.stagingVerificationSecret,
					'content-type': 'application/json',
				},
				body: '{}',
			});
			expect(entry.status).toBe(200);
			const { userId } = stagingVerificationOwnerSessionSchema.parse(JSON.parse(entry.body));
			const cookie = entry.headers.getSetCookie()[0]?.split(';')[0];
			if (!cookie) throw new Error('Missing owner cookie');
			const path = '/oauth/connectors/callback';
			const url = new URL(
				path + '?code=fixture-code&state=opaque-state&sessionPersonId=ignored',
				origin,
			);
			const result = await pairHttp(url, { headers: { host, cookie } });
			expect(calls).toEqual(
				configured
					? [
							{
								method: 'POST',
								path: '/internal/vault-oauth/callback',
								contentType: 'application/json',
								body: {
									code: 'fixture-code',
									state: 'opaque-state',
									sessionPersonId: userId,
									redirectUri: issuer + path,
								},
							},
						]
					: [],
			);
			if (configured) {
				expect(result.status).toBe(303);
				expect(result.headers.get('location')).toBe(issuer + '/owner-ready?connector=connected');
				expect(result.body).toBe('');
			} else {
				expect(result.status).toBe(503);
				expect(JSON.parse(result.body)).toEqual({ error: 'connector-callback-unavailable' });
			}
		} finally {
			await new Promise<void>((resolve) => {
				peer.close(() => resolve());
				peer.closeAllConnections();
			});
			expect(await child.stop()).toEqual({ code: 0, signal: null });
		}
	},
);
