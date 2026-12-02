import { execFile as execFileCallback } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

import { startPairProcess } from '#sign-in-host-node/test-fixtures/sign-in-pair-process';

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

it('refuses writing a pair root reached through a symlink to a protected Router folder', async (): Promise<void> => {
	const temp = await mkdtemp('/tmp/sbp-');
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
	'starts real Central and Sign-in in the foreground, applies the proxy rule, and disconnects on SIGTERM',
	async (): Promise<void> => {
		if (centralBinary === undefined) throw new Error('Expected SIGN_IN_PAIR_CENTRAL_BIN.');
		await access(centralBinary, constants.X_OK);
		const temp = await mkdtemp('/tmp/sbp-');
		const root = join(temp, 'pair');
		const config = join(temp, 'pair.jsonc');
		const [signIn, central] = await reservePorts();
		if (signIn === undefined || central === undefined)
			throw new Error('Expected two assigned ports.');
		let runner: ReturnType<typeof startPairProcess> | undefined;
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
					secret: 'local-fixture-secret-with-sufficient-length',
					turnstileSecretKey: 'fixture-turnstile-secret',
					google: { clientSecret: 'fixture-google-secret' },
					github: { clientSecret: 'fixture-github-secret' },
				}),
			);
			runner = startPairProcess(process.execPath, launch);
			await runner.waitForLine('Pair ready in foreground.');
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
				keys: [expect.objectContaining({ kty: 'OKP' })],
			});
			expect(await runner.stop('SIGTERM')).toEqual({ code: 0, signal: null });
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
	30_000,
);
