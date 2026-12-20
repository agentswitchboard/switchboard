import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import {
	loadPortalConfig,
	type parsePortalConfig,
	PortalConfigRefusal,
} from '#node-host/mcp-portal-server/node-portal-config';

import { syntheticRootKeyRing } from '../../../tool-vault-core/src/vault-store-test-fixture.js';

const rootKeyRingJson = JSON.stringify(syntheticRootKeyRing(1));
let root: string;

function settingsFor(directory: string): Omit<ReturnType<typeof parsePortalConfig>, 'hostname'> {
	return {
		port: 0,
		vaultEnvironment: 'development',
		vaultDirectory: join(directory, 'vault'),
		rootKeyRingFile: join(directory, 'ring.json'),
		centralSocketPath: join(directory, 'signin.sock'),
	};
}

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'portal-config-'));
	const settings = settingsFor(root);
	await mkdir(settings.vaultDirectory, { mode: 0o700 });
	await writeFile(settings.rootKeyRingFile, rootKeyRingJson, { mode: 0o600 });
	await writeFile(join(root, 'portal.jsonc'), JSON.stringify(settings));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

async function expectRefusal(field: 'rootKeyRingFile' | 'vaultDirectory'): Promise<void> {
	const result = loadPortalConfig(join(root, 'portal.jsonc'));
	await expect(result).rejects.toBeInstanceOf(PortalConfigRefusal);
	await expect(result).rejects.toHaveProperty('paths', [[field]]);
}

it('refuses a symlink even when its target is a valid private ring', async () => {
	const settings = settingsFor(root);
	const link = join(root, 'linked-ring.json');
	await symlink(settings.rootKeyRingFile, link);
	await writeFile(
		join(root, 'portal.jsonc'),
		JSON.stringify({ ...settings, rootKeyRingFile: link }),
	);
	await expectRefusal('rootKeyRingFile');
});

it('refuses an existing vault directory with mode 0755', async () => {
	await chmod(settingsFor(root).vaultDirectory, 0o755);
	await expectRefusal('vaultDirectory');
});

it('loads a regular 0600 ring and settings in private directories', async () => {
	const loaded = await loadPortalConfig(join(root, 'portal.jsonc'));
	expect(loaded.settings).toEqual({ ...settingsFor(root), hostname: '127.0.0.1' });
	expect(loaded.rootKeyRingJson === rootKeyRingJson).toBe(true);
});
