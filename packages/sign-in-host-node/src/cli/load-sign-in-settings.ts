import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { parse, visit, type ParseError, type ParseOptions } from 'jsonc-parser';
import { z } from 'zod';

import { slotSettings, validSlots } from '#sign-in-host-node/sign-in-node-host';
const configFileSchema = z.looseObject({ secretsFile: z.string().refine(isAbsolute) });
const providerConfigSchema = z.looseObject({});
const providerSecretsSchema = z.strictObject({ clientSecret: z.unknown().optional() });
const secretsFileSchema = z
	.strictObject({
		...slotSettings,
		secret: z.unknown().optional(),
		turnstileSecretKey: z.unknown().optional(),
		stagingVerificationSecret: z.unknown().optional(),
		google: providerSecretsSchema.optional(),
		github: providerSecretsSchema.optional(),
	})
	.refine(validSlots, { path: ['keyWrapKekSlotA', 'keyWrapKekSlotB'] });
const jsoncOptions = { allowTrailingComma: true, disallowComments: false } satisfies ParseOptions;

export type SignInDiagnosticPaths = readonly (readonly (string | number)[])[];
type SettingsLoadResult =
	| { readonly kind: 'loaded'; readonly settings: unknown; readonly centralSocketPath: unknown }
	| {
			readonly kind: 'refused';
			readonly error: 'config-file-refused' | 'config-contains-secret' | 'secrets-file-refused';
			readonly paths: SignInDiagnosticPaths;
	  };

export function signInIssuePaths(error: z.ZodError): SignInDiagnosticPaths {
	return error.issues.map(({ path }) =>
		path.map((segment) => (typeof segment === 'symbol' ? String(segment) : segment)),
	);
}

function forbiddenConfigPaths(contents: string): SignInDiagnosticPaths {
	const paths: (readonly (string | number)[])[] = [];
	// Inspect occurrences, including ones overwritten by a later property in the same file.
	visit(
		contents,
		{
			onObjectProperty(key, _offset, _length, _line, _column, enclosingPath): void {
				const parents = enclosingPath();
				if (key === 'keyWrapKeks' && parents.length === 0)
					paths.push(['Replace keyWrapKeks with keyWrapKekSlotA and keyWrapKekSlotB']);
				else if (key === '__proto__') paths.push([]);
				else if (
					parents.length === 0 &&
					(key === 'keyWrapKekSlotA' ||
						key === 'keyWrapKekSlotB' ||
						key === 'secret' ||
						key === 'turnstileSecretKey' ||
						key === 'stagingVerificationSecret')
				)
					paths.push([key]);
				else if (
					key === 'clientSecret' &&
					parents.length === 1 &&
					(parents[0] === 'google' || parents[0] === 'github')
				)
					paths.push([parents[0], key]);
			},
		},
		jsoncOptions,
	);
	return paths;
}

async function readPrivateSecretsFile(filePath: string): Promise<unknown> {
	// Check the descriptor that is read, so replacing the path cannot substitute another file.
	const file = await open(
		filePath,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const entry = await file.stat();
		if (!entry.isFile() || entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0)
			throw new Error('Invalid secrets file permissions');
		const contents: unknown = JSON.parse(await file.readFile('utf8'));
		return contents;
	} finally {
		await file.close();
	}
}

interface SecretsPathSegment {
	readonly key: string | number;
	readonly parent: SecretsPathSegment | null;
}

function findOwnPrototypeKeyPath(input: unknown): readonly (string | number)[] | undefined {
	const pending: { readonly value: unknown; readonly path: SecretsPathSegment | null }[] = [
		{ value: input, path: null },
	];
	while (pending.length !== 0) {
		const current = pending.pop();
		if (current === undefined || typeof current.value !== 'object' || current.value === null)
			continue;
		if (Object.hasOwn(current.value, '__proto__')) {
			const path: (string | number)[] = ['__proto__'];
			for (let segment = current.path; segment !== null; segment = segment.parent) {
				path.push(segment.key);
			}
			return path.toReversed();
		}
		const entries: [string, unknown][] = Object.entries(current.value);
		const isArray = Array.isArray(current.value);
		for (const [key, value] of entries) {
			pending.push({ value, path: { key: isArray ? Number(key) : key, parent: current.path } });
		}
	}
	return undefined;
}

function mergeProviderSecrets(
	config: unknown,
	secrets: z.infer<typeof providerSecretsSchema> | undefined,
): unknown {
	const provider = providerConfigSchema.safeParse(config);
	return provider.success ? { ...provider.data, ...secrets } : config;
}

export async function loadSignInSettings(filePath: string): Promise<SettingsLoadResult> {
	let contents: string;
	try {
		contents = await readFile(filePath, 'utf8');
	} catch {
		return { kind: 'refused', error: 'config-file-refused', paths: [] };
	}
	const errors: ParseError[] = [];
	const rawConfig: unknown = parse(contents, errors, jsoncOptions);
	if (errors.length !== 0) return { kind: 'refused', error: 'config-file-refused', paths: [] };
	const forbiddenPaths = forbiddenConfigPaths(contents);
	if (forbiddenPaths.length !== 0)
		return { kind: 'refused', error: 'config-contains-secret', paths: forbiddenPaths };
	const config = configFileSchema.safeParse(rawConfig);
	if (!config.success)
		return { kind: 'refused', error: 'config-file-refused', paths: signInIssuePaths(config.error) };

	const { secretsFile, ...publicSettings } = config.data;
	let rawSecrets: unknown;
	try {
		rawSecrets = await readPrivateSecretsFile(secretsFile);
	} catch {
		return { kind: 'refused', error: 'secrets-file-refused', paths: [] };
	}
	// Reject the own key before object parsing can discard it.
	const prototypeKeyPath = findOwnPrototypeKeyPath(rawSecrets);
	if (prototypeKeyPath !== undefined)
		return { kind: 'refused', error: 'secrets-file-refused', paths: [prototypeKeyPath] };
	if (rawSecrets && typeof rawSecrets === 'object' && 'keyWrapKeks' in rawSecrets)
		return {
			kind: 'refused',
			error: 'secrets-file-refused',
			paths: [['Replace keyWrapKeks with keyWrapKekSlotA and keyWrapKekSlotB']],
		};
	const secrets = secretsFileSchema.safeParse(rawSecrets);
	if (!secrets.success)
		return {
			kind: 'refused',
			error: 'secrets-file-refused',
			paths: signInIssuePaths(secrets.error),
		};
	const { google, github, ...hostSecrets } = secrets.data;
	const settings = {
		...publicSettings,
		...hostSecrets,
		google: mergeProviderSecrets(publicSettings.google, google),
		github: mergeProviderSecrets(publicSettings.github, github),
	};
	return { kind: 'loaded', settings, centralSocketPath: publicSettings.centralSocketPath };
}
