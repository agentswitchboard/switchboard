import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

import { parseRootKekRing, vaultEnvironmentSchema } from '@agent-collaboration/tool-vault-core';
import { parse, visit, type ParseError } from 'jsonc-parser';
import { z } from 'zod';

const absolutePath = z
	.string()
	.refine(isAbsolute)
	.refine((value) => !value.includes('\0'));
const portalConfigSchema = z.strictObject({
	hostname: z.string().trim().min(1).default('127.0.0.1'),
	port: z.number().int().min(0).max(65535),
	vaultDirectory: absolutePath,
	rootKeyRingFile: absolutePath,
	vaultEnvironment: vaultEnvironmentSchema,
	// Tokio serves /internal/mcp-portal on signin.sock until Slice B splits mcp-portal.sock.
	centralSocketPath: absolutePath,
	vaultOAuthSocketPath: absolutePath.optional(),
	callerAuth: z.strictObject({ issuer: z.url(), jwksUrl: z.url() }).optional(),
});
type PortalConfig = z.infer<typeof portalConfigSchema>;

export class PortalConfigRefusal extends Error {
	constructor(readonly paths: readonly (readonly string[])[] = []) {
		super('invalid-configuration');
	}
}

export function parsePortalConfig(contents: string): PortalConfig {
	const options = { allowTrailingComma: true };
	const keys = new Set<string>();
	// Check occurrences before parsing can discard a prototype key or overwrite a field.
	visit(
		contents,
		{
			onObjectProperty(key, _offset, _length, _line, _column, path) {
				const id = JSON.stringify([...path(), key]);
				if (key === '__proto__' || keys.has(id)) throw new PortalConfigRefusal();
				keys.add(id);
			},
		},
		options,
	);
	const errors: ParseError[] = [];
	const value: unknown = parse(contents, errors, options);
	if (errors.length) throw new PortalConfigRefusal();
	const parsed = portalConfigSchema.safeParse(value);
	if (!parsed.success)
		throw new PortalConfigRefusal(parsed.error.issues.map((issue) => issue.path.map(String)));
	return parsed.data;
}

async function privateDirectory(path: string): Promise<void> {
	const entry = await lstat(path);
	if (!entry.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o777) !== 0o700)
		throw new Error('private directory required');
}

async function readPrivateRing(path: string): Promise<string> {
	await privateDirectory(dirname(path));
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600)
			throw new Error('private file required');
		const contents = await file.readFile('utf8');
		if (!parseRootKekRing(contents).ok) throw new Error('invalid key ring');
		return contents;
	} finally {
		await file.close();
	}
}

export async function loadPortalConfig(
	path: string,
): Promise<{ settings: PortalConfig; rootKeyRingJson: string }> {
	let field: keyof PortalConfig | undefined;
	try {
		const settings = parsePortalConfig(await readFile(path, 'utf8'));
		field = 'centralSocketPath';
		await privateDirectory(dirname(settings.centralSocketPath));
		if (settings.vaultOAuthSocketPath !== undefined) {
			field = 'vaultOAuthSocketPath';
			await privateDirectory(dirname(settings.vaultOAuthSocketPath));
		}
		field = 'rootKeyRingFile';
		const rootKeyRingJson = await readPrivateRing(settings.rootKeyRingFile);
		field = 'vaultDirectory';
		await mkdir(settings.vaultDirectory, { recursive: true, mode: 0o700 });
		await privateDirectory(settings.vaultDirectory);
		return { settings, rootKeyRingJson };
	} catch (error) {
		if (error instanceof PortalConfigRefusal) throw error;
		throw new PortalConfigRefusal(field === undefined ? [] : [[field]]);
	}
}
