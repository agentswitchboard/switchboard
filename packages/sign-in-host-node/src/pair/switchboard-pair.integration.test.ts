import { execFile as execFileCallback } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

import { startPairProcessGroup } from '#sign-in-host-node/test-fixtures/sign-in-pair-process';

const executable = fileURLToPath(new URL('../../dist/cli/switchboard-pair.js', import.meta.url));
const execFile = promisify(execFileCallback);
const centralBinary = process.env.SIGN_IN_PAIR_CENTRAL_BIN;
const pairInput = {
	name: 'loopback',
	machineName: 'fixture.tailnet.ts.net',
	ownerEmail: 'owner@example.invalid',
	google: { clientId: 'fixture-google' },
	github: { clientId: 'fixture-github' },
	turnstileSiteKey: 'fixture-turnstile',
};

async function reservePorts(): Promise<readonly number[]> {
	const servers = [createServer(), createServer()];
	try {
		return await Promise.all(
			servers.map(async (server): Promise<number> => {
				await new Promise<void>((resolve, reject) => {
					server.once('error', reject);
					server.listen(0, '127.0.0.1', resolve);
				});
				const address = server.address();
				if (address === null || typeof address === 'string')
					throw new Error('Expected loopback port.');
				return address.port;
			}),
		);
	} finally {
		await Promise.all(
			servers.map(
				(server) =>
					new Promise<void>((resolve) => {
						server.close((): void => resolve());
					}),
			),
		);
	}
}

async function listenerProcessGroup(port: number): Promise<string> {
	const { stdout } = await execFile('/usr/sbin/lsof', [
		'-nP',
		`-iTCP:${port}`,
		'-sTCP:LISTEN',
		'-Fp',
	]);
	const pid = /^p(\d+)$/mu.exec(stdout)?.[1];
	if (pid === undefined) throw new Error(`No listener on port ${port}.`);
	return (await execFile('/bin/ps', ['-o', 'pgid=', '-p', pid])).stdout.trim();
}

it('refuses writing a pair root reached through a symlink to a protected Router folder', async (): Promise<void> => {
	const temp = await mkdtemp(join(tmpdir(), 'sbp-'));
	try {
		const protectedRoot = join(temp, '.codex-router');
		const alias = join(temp, 'alias');
		const config = join(temp, 'pair.jsonc');
		await mkdir(protectedRoot, { mode: 0o700 });
		await symlink(protectedRoot, alias);
		await writeFile(
			config,
			JSON.stringify({
				...pairInput,
				centralBinary: '/unused',
				root: join(alias, 'pair'),
			}),
		);
		await expect(
			execFile(process.execPath, [executable, 'init', '--config', config], {
				env: { ...process.env, HOME: temp },
			}),
		).rejects.toMatchObject({
			code: 2,
			stderr: expect.stringContaining('protected Router directory'),
		});
		await expect(stat(join(protectedRoot, 'pair'))).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

it.skipIf(centralBinary === undefined || process.platform !== 'darwin')(
	'starts real Central and Sign-in, applies the proxy rule, and closes both cleanly after process-group SIGINT',
	async (): Promise<void> => {
		if (centralBinary === undefined) throw new Error('Expected SIGN_IN_PAIR_CENTRAL_BIN.');
		await access(centralBinary, constants.X_OK);
		const temp = await mkdtemp(join(tmpdir(), 'sbp-'));
		const root = join(temp, 'pair');
		const config = join(temp, 'pair.jsonc');
		const [signIn, central] = await reservePorts();
		if (signIn === undefined || central === undefined)
			throw new Error('Expected two assigned ports.');
		let runner: ReturnType<typeof startPairProcessGroup> | undefined;
		try {
			await writeFile(
				config,
				JSON.stringify({
					...pairInput,
					centralBinary,
					root,
					ports: { signIn, central },
				}),
			);
			const baseCommand = [executable, 'init', '--config', config];
			await execFile(process.execPath, baseCommand);
			const idsPath = join(root, 'config/pair-ids.json');
			const secretsPath = join(root, 'config/sign-in.secrets.json');
			const ids = await readFile(idsPath);
			const secretsTemplate = await readFile(secretsPath);
			await execFile(process.execPath, baseCommand);
			expect(await readFile(idsPath)).toEqual(ids);
			expect(await readFile(secretsPath)).toEqual(secretsTemplate);
			expect((await stat(secretsPath)).mode & 0o777).toBe(0o600);

			const launch = [executable, 'start', '--config', config, '--foreground', '--no-serve'];
			await expect(execFile(process.execPath, launch)).rejects.toMatchObject({
				code: 2,
				stderr: expect.stringContaining(
					'turnstileSecretKey, google.clientSecret, github.clientSecret',
				),
			});
			await writeFile(
				secretsPath,
				JSON.stringify({
					keyWrapKekSlotA: {
						kek_id: '019f0000-0000-7000-8000-000000000002',

						generation: 1,
						key_b64url: 'A'.repeat(43),
					},
					secret: 'local-fixture-secret-with-sufficient-length',
					turnstileSecretKey: 'fixture-turnstile-secret',
					google: { clientSecret: 'fixture-google-secret' },
					github: { clientSecret: 'fixture-github-secret' },
				}),
			);
			runner = startPairProcessGroup(process.execPath, launch);
			await runner.waitForLine('Pair ready in foreground.');
			const [centralGroup, signInGroup] = await Promise.all([
				listenerProcessGroup(central),
				listenerProcessGroup(signIn),
			]);
			expect(runner.pid).toBeDefined();
			expect(centralGroup).toMatch(/^\d+$/u);
			expect(signInGroup).toMatch(/^\d+$/u);
			expect(new Set([centralGroup, signInGroup, String(runner.pid)]).size).toBe(3);
			expect((await stat(join(root, 'central/signin.sock'))).isSocket()).toBe(true);
			const link = `http://127.0.0.1:${central}/v1/organizations/11111111-1111-7111-8111-111111111111/link`;
			const jwks = `http://127.0.0.1:${signIn}/api/auth/jwks`;
			expect((await fetch(link)).status).toBe(426);
			const unforwarded = await fetch(jwks);
			expect(unforwarded.status).toBe(400);
			expect(await unforwarded.json()).toEqual({ error: 'invalid-request' });
			const forwarded = await fetch(jwks, { headers: { 'x-forwarded-for': '192.0.2.5' } });
			expect(forwarded.status).toBe(200);
			expect(await forwarded.json()).toMatchObject({
				keys: [expect.objectContaining({ kty: 'AKP', alg: 'ML-DSA-65' })],
			});
			// The pair exits 0 only after observing exit 0 from each child.
			expect(await runner.stop('SIGINT')).toEqual({ code: 0, signal: null });
			expect(runner.stderrLines.some((line) => line.includes('listener-stopped'))).toBe(true);
			expect(runner.stdoutLines.some((line) => line.startsWith('central stopped'))).toBe(true);
			runner = undefined;
			await expect(fetch(link)).rejects.toThrow();
			await expect(fetch(jwks)).rejects.toThrow();
		} finally {
			try {
				await runner?.stop();
			} finally {
				await rm(temp, { recursive: true, force: true });
			}
		}
	},
	50_000,
);
