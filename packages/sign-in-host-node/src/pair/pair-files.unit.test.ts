import { expect, it } from 'vitest';

import { initializePair, type PairFileStore } from '#sign-in-host-node/pair/pair-files';
import { pairPaths, type PairSettings } from '#sign-in-host-node/pair/pair-settings';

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
