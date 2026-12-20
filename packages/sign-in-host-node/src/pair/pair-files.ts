import { createHash, randomBytes } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { z } from 'zod';

import {
	derivePairConfigs,
	machineNameSchema,
	mintPairIds,
	pairIdsSchema,
	pairPaths,
	parsePairJson,
	PairRefusal,
	type PairIds,
	type PairPaths,
	type PairSettings,
} from '#sign-in-host-node/pair/pair-settings';
import { slotSettings, validSlots } from '#sign-in-host-node/sign-in-node-host';

const filesystemErrorSchema = z.looseObject({ code: z.string() });

export function hasFileError(error: unknown, code: string): boolean {
	const parsed = filesystemErrorSchema.safeParse(error);
	return parsed.success && parsed.data.code === code;
}

async function statIfPresent(path: string): Promise<Stats | null> {
	try {
		return await lstat(path);
	} catch (error) {
		if (hasFileError(error, 'ENOENT')) return null;
		throw error;
	}
}

async function prospectiveRealPath(path: string): Promise<string> {
	const entry = await statIfPresent(path);
	if (entry === null) return join(await prospectiveRealPath(dirname(path)), basename(path));
	try {
		return await realpath(path);
	} catch (error) {
		if (entry.isSymbolicLink() && hasFileError(error, 'ENOENT'))
			throw new PairRefusal(`Pair path uses a dangling symlink: ${path}.`);
		throw error;
	}
}

function containsPath(parent: string, path: string): boolean {
	const suffix = relative(parent, path);
	return (
		suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`))
	);
}

export async function assertSafePairRoot(home: string, root: string): Promise<void> {
	const actual = await prospectiveRealPath(root);
	const actualHome = await realpath(home);
	for (const name of ['.codex-router', '.codex-router-debug', '.codex']) {
		const protectedPath = join(actualHome, name);
		const protectedRealPath = await prospectiveRealPath(protectedPath);
		if (
			[protectedPath, protectedRealPath].some(
				(path) => containsPath(path, actual) || containsPath(actual, path),
			)
		)
			throw new PairRefusal(`Pair root overlaps a protected Router directory (${name}).`);
	}
}

function isOwnedPrivate(entry: Stats, mode: number): boolean {
	return entry.uid === process.getuid?.() && (entry.mode & 0o7777) === mode;
}

async function assertPrivateDirectory(path: string): Promise<void> {
	const entry = await statIfPresent(path);
	if (entry === null || !entry.isDirectory() || !isOwnedPrivate(entry, 0o700))
		throw new PairRefusal(`Expected a private directory (0700): ${path}.`);
}

async function ensurePrivateDirectory(path: string): Promise<void> {
	try {
		await mkdir(path, { mode: 0o700 });
	} catch (error) {
		if (!hasFileError(error, 'EEXIST')) throw error;
	}
	await assertPrivateDirectory(path);
}

export async function readPrivatePairFile(path: string): Promise<string | null> {
	try {
		const handle = await open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const entry = await handle.stat();
			if (!entry.isFile() || !isOwnedPrivate(entry, 0o600))
				throw new PairRefusal(`Expected an owned private file (0600): ${basename(path)}.`);
			return await handle.readFile('utf8');
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (hasFileError(error, 'ENOENT')) return null;
		if (hasFileError(error, 'ELOOP'))
			throw new PairRefusal(`Expected a regular file: ${basename(path)}.`);
		throw error;
	}
}

async function writePairFile(path: string, contents: string): Promise<void> {
	const temporary = join(dirname(path), `.${randomBytes(16).toString('hex')}.tmp`);
	try {
		await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
		await rename(temporary, path);
	} finally {
		await unlink(temporary).catch((error: unknown): void => {
			if (!hasFileError(error, 'ENOENT')) throw error;
		});
	}
}

function jsonFile(value: object): string {
	return `${JSON.stringify(value, null, '\t')}\n`;
}

function checkPairIds(rawIds: string | null, name: string): PairIds {
	if (rawIds === null)
		throw new PairRefusal('Pair root has no pair-ids.json. Use a fresh root or run init.');
	const ids = pairIdsSchema.safeParse(parsePairJson(rawIds));
	if (
		!ids.success ||
		ids.data.adminPageClientId !== `switchboard-admin-page-${name}` ||
		ids.data.ownerFleetCliClientId !== `switchboard-fleet-cli-${name}` ||
		ids.data.ownerCliClientId !== `switchboard-owner-cli-${name}`
	)
		throw new PairRefusal('Pair identity file does not match this name.');
	return ids.data;
}

export interface PairFileStore {
	readonly enterRoot: (settings: PairSettings) => Promise<'created' | 'existing'>;
	readonly read: (path: string) => Promise<string | null>;
	readonly write: (path: string, contents: string) => Promise<void>;
	readonly createSecrets: (path: string) => Promise<void>;
}

export async function initializePair(props: {
	readonly settings: PairSettings;
	readonly rewrite: boolean;
	readonly files: PairFileStore;
}): Promise<void> {
	const { settings, rewrite, files } = props;
	const paths = pairPaths(settings.root);
	const proposedIds = mintPairIds(settings.name);
	const proposedConfig = derivePairConfigs(settings, proposedIds);
	const root = await files.enterRoot(settings);
	const ids =
		root === 'created' ? proposedIds : checkPairIds(await files.read(paths.ids), settings.name);
	const config = root === 'created' ? proposedConfig : derivePairConfigs(settings, ids);
	if (root === 'created') await files.write(paths.ids, jsonFile(ids));
	const priorCentral = await files.read(paths.centralConfig);
	const priorSignIn = await files.read(paths.signInConfig);
	const changedFields = changedConfigFields(priorCentral, priorSignIn, config);
	if (!rewrite && changedFields.length > 0)
		throw new PairRefusal(
			`Derived settings changed: ${changedFields.join(', ')}. Run init --rewrite.`,
		);
	if (!matchesConfig(priorCentral, config.central))
		await files.write(paths.centralConfig, jsonFile(config.central));
	if (!matchesConfig(priorSignIn, config.signIn))
		await files.write(paths.signInConfig, jsonFile(config.signIn));
	if ((await files.read(paths.secrets)) === null) await files.createSecrets(paths.secrets);
}

export function createPairFileStore(home: string): PairFileStore {
	return {
		async enterRoot(settings): Promise<'created' | 'existing'> {
			await assertSafePairRoot(home, settings.root);
			const paths = pairPaths(settings.root);
			let root: 'created' | 'existing' = 'existing';
			if ((await statIfPresent(settings.root)) === null) {
				await mkdir(dirname(settings.root), { recursive: true, mode: 0o700 });
				try {
					await mkdir(settings.root, { mode: 0o700 });
					root = 'created';
				} catch (error) {
					if (!hasFileError(error, 'EEXIST')) throw error;
				}
			}
			await assertPrivateDirectory(settings.root);
			if (root === 'existing') {
				await assertPrivateDirectory(paths.configDirectory);
				checkPairIds(await readPrivatePairFile(paths.ids), settings.name);
			}
			await ensurePrivateDirectory(paths.configDirectory);
			await ensurePrivateDirectory(paths.centralDirectory);
			await ensurePrivateDirectory(paths.signInDirectory);
			return root;
		},
		read: readPrivatePairFile,
		write: writePairFile,
		async createSecrets(path): Promise<void> {
			try {
				await writeFile(
					path,
					jsonFile({
						keyWrapKekSlotA: {
							kek_id: createWebSignInCapabilities().ids.nextId(),
							generation: 1,

							key_b64url: randomBytes(32).toString('base64url'),
						},
						secret: randomBytes(48).toString('base64'),
						turnstileSecretKey: '',
						google: { clientSecret: '' },
						github: { clientSecret: '' },
					}),
					{ mode: 0o600, flag: 'wx' },
				);
			} catch (error) {
				if (!hasFileError(error, 'EEXIST')) throw error;
				await readPrivatePairFile(path);
			}
		},
	};
}

const recordSchema = z.record(z.string(), z.unknown());

function differingPaths(previous: unknown, expected: unknown, path: string): readonly string[] {
	if (isDeepStrictEqual(previous, expected)) return [];
	const oldFields = recordSchema.safeParse(previous);
	const newFields = recordSchema.safeParse(expected);
	if (!oldFields.success || !newFields.success) return [path];
	const keys = new Set([...Object.keys(oldFields.data), ...Object.keys(newFields.data)]);
	return [...keys].flatMap((key) =>
		differingPaths(oldFields.data[key], newFields.data[key], `${path}.${key}`),
	);
}

function changedConfigFields(
	central: string | null,
	signIn: string | null,
	expected: ReturnType<typeof derivePairConfigs>,
): readonly string[] {
	return [
		...(central === null
			? []
			: differingPaths(parsePairJson(central), expected.central, 'central')),
		...(signIn === null ? [] : differingPaths(parsePairJson(signIn), expected.signIn, 'signIn')),
	];
}

function matchesConfig(contents: string | null, expected: object): boolean {
	return contents !== null && isDeepStrictEqual(parsePairJson(contents), expected);
}

export interface InitializedPair {
	readonly ids: PairIds;
	readonly paths: PairPaths;
	readonly configHashes: { readonly central: string; readonly signIn: string };
}

const initializedIssuerSchema = z.looseObject({
	signIn: z.looseObject({ issuer: z.url({ protocol: /^https$/u }) }),
});

export async function readInitializedMachineName(root: string, home: string): Promise<string> {
	const paths = pairPaths(root);
	await assertSafePairRoot(home, root);
	await assertPrivateDirectory(root);
	await assertPrivateDirectory(paths.configDirectory);
	const contents = await readPrivatePairFile(paths.centralConfig);
	if (contents === null) throw new PairRefusal('Run init to generate both service configs.');
	const config = initializedIssuerSchema.safeParse(parsePairJson(contents));
	if (config.success) {
		const machine = machineNameSchema.safeParse(new URL(config.data.signIn.issuer).hostname);
		if (machine.success) return machine.data;
	}
	throw new PairRefusal('Expected the initialized Central configuration to name an HTTPS issuer.');
}

export async function readInitializedPair(
	settings: PairSettings,
	home: string,
): Promise<InitializedPair> {
	const paths = pairPaths(settings.root);
	await assertSafePairRoot(home, settings.root);
	for (const directory of [
		settings.root,
		paths.configDirectory,
		paths.centralDirectory,
		paths.signInDirectory,
	])
		await assertPrivateDirectory(directory);
	const ids = checkPairIds(await readPrivatePairFile(paths.ids), settings.name);
	const [central, signIn] = await Promise.all([
		readPrivatePairFile(paths.centralConfig),
		readPrivatePairFile(paths.signInConfig),
	]);
	if (central === null || signIn === null)
		throw new PairRefusal('Run init to generate both service configs.');
	const changedFields = changedConfigFields(central, signIn, derivePairConfigs(settings, ids));
	if (changedFields.length > 0)
		throw new PairRefusal(
			`Derived settings changed: ${changedFields.join(', ')}. Restore pair.jsonc or run init --rewrite.`,
		);
	return {
		ids,
		paths,
		configHashes: {
			central: createHash('sha256').update(central).digest('hex'),
			signIn: createHash('sha256').update(signIn).digest('hex'),
		},
	};
}

const completedSecretsSchema = z
	.strictObject({
		...slotSettings,
		secret: z.string().trim().min(32),
		turnstileSecretKey: z.string().trim().min(1),
		google: z.strictObject({ clientSecret: z.string().trim().min(1) }),
		github: z.strictObject({ clientSecret: z.string().trim().min(1) }),
	})
	.refine(validSlots, { path: ['keyWrapKekSlotA', 'keyWrapKekSlotB'] });

export async function assertCompletedSecrets(path: string): Promise<void> {
	const contents = await readPrivatePairFile(path);
	if (contents === null) throw new PairRefusal('Run init to create sign-in.secrets.json.');
	let input: unknown;
	try {
		input = JSON.parse(contents);
	} catch {
		throw new PairRefusal('Invalid JSON in sign-in.secrets.json.');
	}
	const secrets = completedSecretsSchema.safeParse(input);
	if (!secrets.success) {
		const paths = secrets.error.issues.map(
			(issue) => issue.path.join('.') || 'sign-in.secrets.json',
		);
		throw new PairRefusal(`Missing or invalid secrets: ${paths.join(', ')}.`);
	}
}
