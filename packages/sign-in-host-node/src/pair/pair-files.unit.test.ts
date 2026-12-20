import { chmod, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import {
	assertCompletedSecrets,
	createPairFileStore,
	initializePair,
	type PairFileStore,
} from '#sign-in-host-node/pair/pair-files';
import { PairRefusal, pairPaths, type PairSettings } from '#sign-in-host-node/pair/pair-settings';

const settings: PairSettings = {
	name: 'lab',
	root: '/tmp/lab',
	machineName: 'lab.example.ts.net',
	ports: { signIn: 9200, central: 9300, httpsSignIn: 443, httpsCentral: 8443 },
	centralBinary: '/bin/codex-router',
	nodeBinary: '/bin/node',
	ownerEmail: 'owner@example.invalid',
	google: { clientId: 'google-client' },
	github: { clientId: 'github-client' },
	turnstileSiteKey: 'site-key',
};

it('does no writes on re-init and preserves installed IDs and secrets on rewrite', async (): Promise<void> => {
	const paths = pairPaths(settings.root);
	const contents = new Map<string, string>();
	const writes: string[] = [];
	let created = false;
	const files: PairFileStore = {
		enterRoot(): Promise<'created' | 'existing'> {
			if (created) return Promise.resolve('existing');
			created = true;
			return Promise.resolve('created');
		},
		read: (path) => Promise.resolve(contents.get(path) ?? null),
		write(path, value): Promise<void> {
			writes.push(path);
			contents.set(path, value);
			return Promise.resolve();
		},
		createSecrets(path): Promise<void> {
			writes.push(path);
			contents.set(path, 'installed secret');
			return Promise.resolve();
		},
	};

	await initializePair({ files, settings, rewrite: false });
	expect(writes).toEqual([paths.ids, paths.centralConfig, paths.signInConfig, paths.secrets]);
	const installedIds = contents.get(paths.ids);
	const installedConfig = contents.get(paths.centralConfig);
	writes.length = 0;
	await initializePair({ files, settings, rewrite: false });
	expect(writes).toEqual([]);

	const changed = { ...settings, ports: { ...settings.ports, central: 9400 } };
	await expect(initializePair({ files, settings: changed, rewrite: false })).rejects.toThrow(
		'central.listen',
	);
	expect(writes).toEqual([]);
	await initializePair({ files, settings: changed, rewrite: true });
	expect(writes).toEqual([paths.centralConfig]);
	expect(contents.get(paths.centralConfig)).not.toBe(installedConfig);
	expect(contents.get(paths.ids)).toBe(installedIds);
	expect(contents.get(paths.secrets)).toBe('installed secret');
});

it('leaves no pair root when the derived Sign-in settings refuse the issuer', async (): Promise<void> => {
	const home = await mkdtemp(join(tmpdir(), 'del08-init-'));
	try {
		const root = join(home, 'missing', 'pair');
		await expect(
			initializePair({
				settings: { ...settings, root, machineName: 'app.localhost' },
				rewrite: false,
				files: createPairFileStore(home),
			}),
		).rejects.toThrow('Derived Sign-in configuration was refused.');
		await expect(stat(join(home, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it('refuses a root reached through a dangling symlink', async (): Promise<void> => {
	const home = await mkdtemp(join(tmpdir(), 'del08-link-'));
	try {
		const link = join(home, 'alias');
		const missingTarget = join(home, '.codex-router', 'missing');
		await symlink(missingTarget, link);
		await expect(
			initializePair({
				settings: { ...settings, root: join(link, 'pair') },
				rewrite: false,
				files: createPairFileStore(home),
			}),
		).rejects.toBeInstanceOf(PairRefusal);
		await expect(stat(missingTarget)).rejects.toMatchObject({ code: 'ENOENT' });
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it('accepts complete private secrets and refuses a 0644 file and a symlink to a private file', async (): Promise<void> => {
	const home = await mkdtemp(join(tmpdir(), 'del08-secrets-'));
	try {
		const secrets = join(home, 'sign-in.secrets.json');
		await writeFile(
			secrets,
			JSON.stringify({
				keyWrapKekSlotA: {
					kek_id: '019f0000-0000-7000-8000-000000000002',

					generation: 1,
					key_b64url: 'A'.repeat(43),
				},
				secret: 'fixture-auth-secret-with-sufficient-length',
				turnstileSecretKey: 'fixture-turnstile',
				google: { clientSecret: 'fixture-google' },
				github: { clientSecret: 'fixture-github' },
			}),
			{ mode: 0o600 },
		);
		const link = join(home, 'alias.json');
		await symlink(secrets, link);
		await expect(assertCompletedSecrets(secrets)).resolves.toBeUndefined();
		await expect(assertCompletedSecrets(link)).rejects.toThrow('Expected a regular file');
		await chmod(secrets, 0o644);
		await expect(assertCompletedSecrets(secrets)).rejects.toThrow(
			'Expected an owned private file (0600)',
		);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
