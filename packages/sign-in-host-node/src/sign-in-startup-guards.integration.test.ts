import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
	startNodeSignInHost,
	type StartNodeSignInHostResult,
} from '#sign-in-host-node/sign-in-node-host';
import {
	settingsWithFixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

let root: string;

beforeEach(async (): Promise<void> => {
	root = await mkdtemp(join(tmpdir(), 'signin-guards-'));
});

afterEach(async (): Promise<void> => {
	vi.restoreAllMocks();
	await rm(root, { recursive: true, force: true });
});

function startFixture(
	settings = signInRunnerSettings({ root }),
): Promise<StartNodeSignInHostResult> {
	return startNodeSignInHost({
		settings: settingsWithFixtureSecrets(settings),
		output: new Writable({
			write(_chunk, _encoding, done): void {
				done();
			},
		}),
	});
}

it('refuses a missing, shared, or other uid socket directory before writing state', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	const refusal = { kind: 'unavailable', reason: 'central-socket-directory-refused' };
	expect(
		await startFixture({ ...settings, centralSocketPath: join(root, 'missing', 'signin.sock') }),
	).toEqual(refusal);
	await chmod(root, 0o755);
	expect(await startFixture(settings)).toEqual(refusal);
	await chmod(root, 0o700);
	const uid = process.getuid?.();
	if (uid === undefined) throw new Error('The sign-in host requires POSIX file ownership');
	vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
	expect(await startFixture(settings)).toEqual(refusal);
	await expect(stat(settings.stateDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('refuses a symlinked socket directory whose private target is accepted directly', async (): Promise<void> => {
	const sharedDirectory = join(root, 'shared');
	await mkdir(sharedDirectory);
	await chmod(sharedDirectory, 0o755);
	const privateDirectory = join(sharedDirectory, 'private');
	await mkdir(privateDirectory, { mode: 0o700 });
	const linkedDirectory = join(sharedDirectory, 'linked');
	await symlink(privateDirectory, linkedDirectory, 'dir');
	const settings = signInRunnerSettings({ root });

	const direct = await startFixture({
		...settings,
		centralSocketPath: join(privateDirectory, 'signin.sock'),
	});
	if (direct.kind !== 'started')
		throw new Error(`Direct private directory refused: ${direct.reason}`);
	await direct.host.close();

	const linked = await startFixture({
		...settings,
		centralSocketPath: join(linkedDirectory, 'signin.sock'),
	});
	if (linked.kind === 'started') await linked.host.close();
	expect(linked.kind).toBe('unavailable');
	if (linked.kind === 'unavailable') expect(linked.reason).toBe('central-socket-directory-refused');
});

it('pins the hostname, allows another port on that host and refuses a new hostname without touching the database', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root });
	await expect(stat(settings.centralSocketPath)).rejects.toMatchObject({ code: 'ENOENT' });
	const first = await startFixture(settings);
	if (first.kind !== 'started') throw new Error(`First start refused: ${first.reason}`);
	await first.host.close();
	const pinPath = join(settings.stateDirectory, 'passkey-relying-party-id');
	expect(await readFile(pinPath, 'utf8')).toBe('127.0.0.1\n');
	expect((await stat(pinPath)).mode & 0o777).toBe(0o600);
	const matching = await startFixture(
		signInRunnerSettings({ root, issuer: 'http://127.0.0.1:9001' }),
	);
	if (matching.kind !== 'started') throw new Error(`Matching restart refused: ${matching.reason}`);
	await matching.host.close();
	const database = join(settings.stateDirectory, 'sign-in.sqlite');
	const originalContents = await readFile(database);
	const originalMtime = (await stat(database)).mtimeMs;

	const changed = await startFixture(
		signInRunnerSettings({ root, issuer: 'http://localhost:9001' }),
	);
	if (changed.kind === 'started') await changed.host.close();

	expect(changed).toEqual({ kind: 'unavailable', reason: 'passkey-relying-party-changed' });
	expect(await readFile(database)).toEqual(originalContents);
	expect((await stat(database)).mtimeMs).toBe(originalMtime);
	expect(await readFile(pinPath, 'utf8')).toBe('127.0.0.1\n');
});
