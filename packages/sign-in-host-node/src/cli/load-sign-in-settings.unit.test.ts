import { chmod, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { loadSignInSettings } from '#sign-in-host-node/cli/load-sign-in-settings';
import { nodeSignInSettingsSchema } from '#sign-in-host-node/sign-in-node-host';
import {
	fixtureSecrets,
	settingsWithFixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

let directory: string;
let configPath: string;
let secretsFile: string;

beforeEach(async (): Promise<void> => {
	directory = await mkdtemp(join(tmpdir(), 'signin-config-'));
	configPath = join(directory, 'sign-in.jsonc');
	secretsFile = join(directory, 'secrets.json');
	await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
	await writeFile(
		configPath,
		JSON.stringify({ ...signInRunnerSettings({ root: directory }), secretsFile }),
	);
});

afterEach(async (): Promise<void> => {
	vi.restoreAllMocks();
	await rm(directory, { recursive: true, force: true });
});

it('accepts comments and a trailing comma, and supplies the merged settings', async (): Promise<void> => {
	const settings = signInRunnerSettings({ root: directory });
	const strict = JSON.stringify({ ...settings, secretsFile });
	await writeFile(configPath, `// Node sign-in\n${strict.slice(0, -1)},}`);

	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'loaded',
		settings: settingsWithFixtureSecrets(settings),
		centralSocketPath: settings.centralSocketPath,
	});
});

it.each([
	'https://getagentswitchboard.com',
	'https://auth.getagentswitchboard.com',
	'https://getagentswitchboard.dev',
	'https://auth.getagentswitchboard.dev',
])(
	'refuses a staging verification secret from the private file on %s',
	async (issuer): Promise<void> => {
		const settings = signInRunnerSettings({ root: directory, issuer });
		await writeFile(
			configPath,
			JSON.stringify({
				...settings,
				configuration: {
					...settings.configuration,
					turnstile: { kind: 'deployed', siteKey: 'fixture-site-key' },
				},
				secretsFile,
			}),
		);
		const { stagingVerificationSecret, ...productionSecrets } = fixtureSecrets;
		await writeFile(secretsFile, JSON.stringify(productionSecrets));
		const ordinary = await loadSignInSettings(configPath);
		if (ordinary.kind !== 'loaded') throw new Error('Expected production settings to load');
		const parsed = nodeSignInSettingsSchema.parse(ordinary.settings);
		expect(parsed.configuration.stagingVerificationEntry).toBeUndefined();
		expect(parsed.stagingVerificationSecret).toBeUndefined();

		await writeFile(secretsFile, JSON.stringify(fixtureSecrets));
		const contaminated = await loadSignInSettings(configPath);
		if (contaminated.kind !== 'loaded')
			throw new Error('Expected the actual file settings to reach validation');
		const rejected = nodeSignInSettingsSchema.safeParse(contaminated.settings);
		expect(rejected.error?.issues).toEqual([
			expect.objectContaining({ path: ['stagingVerificationSecret'] }),
		]);
		expect(rejected.error?.message.includes(stagingVerificationSecret)).toBe(false);
	},
);

it('refuses malformed JSONC and a relative secrets path without echoing values', async (): Promise<void> => {
	await writeFile(configPath, `{ "port": "${fixtureSecrets.secret}"`);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'config-file-refused',
		paths: [],
	});
	await writeFile(configPath, '{"secretsFile":"secrets.json"}');
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'config-file-refused',
		paths: [['secretsFile']],
	});
});

it('refuses every secret key in the plain config, including one in an overwritten object', async (): Promise<void> => {
	await writeFile(configPath, JSON.stringify(fixtureSecrets));
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'config-contains-secret',
		paths: [
			['keyWrapKekSlotA'],
			['secret'],
			['stagingVerificationSecret'],
			['google', 'clientSecret'],
			['github', 'clientSecret'],
		],
	});
	await writeFile(
		configPath,
		`{"google":{"clientSecret":${JSON.stringify(fixtureSecrets.secret)}} ,"google":{},"turnstileSecretKey":null}`,
	);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'config-contains-secret',
		paths: [['google', 'clientSecret'], ['turnstileSecretKey']],
	});
});

it('refuses malformed JSON, unknown secret keys, and public subfields', async (): Promise<void> => {
	await writeFile(secretsFile, `{"secret":${JSON.stringify(fixtureSecrets.secret)},}`);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'secrets-file-refused',
		paths: [],
	});
	await writeFile(
		secretsFile,
		JSON.stringify({ ...fixtureSecrets, [fixtureSecrets.secret]: 'unrecognized' }),
	);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'secrets-file-refused',
		paths: [[]],
	});
	await writeFile(
		secretsFile,
		JSON.stringify({
			keyWrapKekSlotA: fixtureSecrets.keyWrapKekSlotA,
			google: { clientId: fixtureSecrets.secret },
		}),
	);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'secrets-file-refused',
		paths: [['google']],
	});
});

it.each([
	{
		location: 'the secrets root',
		body: { ...fixtureSecrets, ['__proto__']: fixtureSecrets.secret },
		path: ['__proto__'],
	},
	{
		location: 'a provider',
		body: {
			...fixtureSecrets,
			google: { ...fixtureSecrets.google, ['__proto__']: fixtureSecrets.secret },
		},
		path: ['google', '__proto__'],
	},
	{
		location: 'an object in a nested array',
		body: {
			...fixtureSecrets,
			google: { clientSecret: [{ ['__proto__']: fixtureSecrets.secret }] },
		},
		path: ['google', 'clientSecret', 0, '__proto__'],
	},
])('refuses an own __proto__ key in $location', async ({ body, path }): Promise<void> => {
	await writeFile(secretsFile, JSON.stringify(body));
	const result = await loadSignInSettings(configPath);
	expect(result.kind).toBe('refused');
	expect(JSON.stringify(result).includes(fixtureSecrets.secret)).toBe(false);
	expect(result).toEqual({ kind: 'refused', error: 'secrets-file-refused', paths: [path] });
});

it('refuses an own __proto__ key in the plain config', async (): Promise<void> => {
	await writeFile(
		configPath,
		JSON.stringify({ secretsFile, ['__proto__']: fixtureSecrets.secret }),
	);
	expect(await loadSignInSettings(configPath)).toEqual({
		kind: 'refused',
		error: 'config-contains-secret',
		paths: [[]],
	});
});

it('refuses 0644, a foreign uid, and a directory', async (): Promise<void> => {
	const refusal = { kind: 'refused', error: 'secrets-file-refused', paths: [] };
	await chmod(secretsFile, 0o644);
	expect(await loadSignInSettings(configPath)).toEqual(refusal);
	await chmod(secretsFile, 0o600);
	const uid = process.getuid?.();
	if (uid === undefined) throw new Error('The sign-in runner tests require POSIX file ownership');
	const getuid = vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
	expect(await loadSignInSettings(configPath)).toEqual(refusal);
	getuid.mockRestore();
	await writeFile(configPath, JSON.stringify({ secretsFile: directory }));
	expect(await loadSignInSettings(configPath)).toEqual(refusal);
});

it('directs legacy configs and private documents to the two named slots without echoing material', async () => {
	const legacy = { keyWrapKeks: [{ ...fixtureSecrets.keyWrapKekSlotA, role: 'write' }] };
	await writeFile(secretsFile, JSON.stringify(legacy));
	const privateResult = await loadSignInSettings(configPath);
	expect(privateResult).toMatchObject({ kind: 'refused', error: 'secrets-file-refused' });
	expect(JSON.stringify(privateResult)).toMatch(/keyWrapKekSlotA.*keyWrapKekSlotB/u);
	expect(JSON.stringify(privateResult)).not.toContain(fixtureSecrets.keyWrapKekSlotA.key_b64url);
	await writeFile(configPath, JSON.stringify(legacy));
	expect(JSON.stringify(await loadSignInSettings(configPath))).toMatch(
		/keyWrapKekSlotA.*keyWrapKekSlotB/u,
	);
});

it('accepts the private example after replacing its slot and recovery key placeholders', async () => {
	const example = z
		.looseObject({
			recoveryOperatorPublicKeys: z.tuple([
				z.strictObject({ keyId: z.uuidv7(), publicKeyB64url: z.string().startsWith('replace-') }),
			]),
		})
		.parse(
			JSON.parse(
				await readFile(
					new URL('../../examples/sign-in-host-node.secrets.example.json', import.meta.url),
					'utf8',
				),
			),
		);
	const pin = {
		keyId: example.recoveryOperatorPublicKeys[0].keyId,
		publicKeyB64url: Buffer.alloc(1952, 7).toString('base64url'),
	};
	await writeFile(
		secretsFile,
		JSON.stringify({
			...example,
			keyWrapKekSlotA: fixtureSecrets.keyWrapKekSlotA,
			recoveryOperatorPublicKeys: [pin],
		}),
	);
	const loaded = await loadSignInSettings(configPath);
	if (loaded.kind !== 'loaded') throw new Error('Expected valid recovery pins');
	expect(nodeSignInSettingsSchema.parse(loaded.settings).recoveryOperatorPublicKeys).toEqual([pin]);
	await writeFile(
		secretsFile,
		JSON.stringify({ ...fixtureSecrets, recoveryOperatorPublicKeys: [pin, pin] }),
	);
	expect(await loadSignInSettings(configPath)).toMatchObject({
		kind: 'refused',
		error: 'secrets-file-refused',
	});
});
