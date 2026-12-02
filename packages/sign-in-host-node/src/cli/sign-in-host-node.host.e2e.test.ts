import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, expect, it } from 'vitest';

import {
	signInRunnerExecutable,
	startPairProcess,
} from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import {
	fixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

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
			{ timeout: 8_000 },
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

it('maps the startup guards to exit 2 and storage and listener failures to exit 1', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	await writeSettings({ ...settings, centralSocketPath: join(root, 'missing', 'signin.sock') });
	await expectFailure('central-socket-directory-refused', []);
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

it('runs the built executable and closes on SIGTERM', async (): Promise<void> => {
	const child = startPairProcess(runner, ['serve', '--config', config]);
	try {
		const ready = await child.waitForLine('sign-in listening: ');
		expect(ready).toMatch(/^sign-in listening: http:\/\/127\.0\.0\.1:\d+ \(central socket .+\)$/u);
		expect(ready.includes(fixtureSecrets.secret)).toBe(false);
	} finally {
		expect(await child.stop()).toEqual({ code: 0, signal: null });
	}
});
