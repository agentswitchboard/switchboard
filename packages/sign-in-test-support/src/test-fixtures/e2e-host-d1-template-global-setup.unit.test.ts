import { access, lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
	createE2eHostD1TemplateGlobalSetup,
	e2eHostPrebuiltD1TemplateProvideKey,
	type E2eHostD1TemplateProject,
} from '#sign-in-test-support/test-fixtures/e2e-host-d1-template-global-setup';
import {
	getRegisteredPrebuiltLocalD1TemplateManifestPath,
	registerPrebuiltLocalD1TemplateManifest,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-template';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const temporaryDirectories: string[] = [];

async function makeTempDirectory(prefix: string): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

function createFakeProject(options: {
	readonly configWatch?: boolean;
	readonly globalWatch?: boolean;
}): {
	readonly project: E2eHostD1TemplateProject;
	readonly provided: (string | undefined)[];
} {
	const provided: (string | undefined)[] = [];
	const project: E2eHostD1TemplateProject = {
		config: options.configWatch === undefined ? {} : { watch: options.configWatch },
		globalConfig: options.globalWatch === undefined ? {} : { watch: options.globalWatch },
		provide(key, value): void {
			expect(key).toBe(e2eHostPrebuiltD1TemplateProvideKey);
			provided.push(value);
		},
	};
	return { project, provided };
}

async function withIsolatedTemplateEnv(work: () => Promise<void>): Promise<void> {
	const previousManifestEnv = process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	const previousDisableEnv = process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	delete process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
	delete process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
	registerPrebuiltLocalD1TemplateManifest(null);
	try {
		await work();
	} finally {
		registerPrebuiltLocalD1TemplateManifest(null);
		if (previousManifestEnv === undefined) {
			delete process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE;
		} else {
			process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE = previousManifestEnv;
		}
		if (previousDisableEnv === undefined) {
			delete process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE;
		} else {
			process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE = previousDisableEnv;
		}
	}
}

afterEach(async (): Promise<void> => {
	registerPrebuiltLocalD1TemplateManifest(null);
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe('e2e-host-d1-template-global-setup (unit)', (): void => {
	it('does not register a prebuilt D1 template manifest inside the unit project', (): void => {
		expect(getRegisteredPrebuiltLocalD1TemplateManifestPath()).toBeNull();
	});

	it.each([
		{
			label: 'globalConfig.watch=true (config.watch=false)',
			configWatch: false,
			globalWatch: true,
		},
		{ label: 'globalConfig.watch=true (config.watch=true)', configWatch: true, globalWatch: true },
		{ label: 'globalConfig.watch=undefined', configWatch: false, globalWatch: undefined },
	])(
		'disables template preparation and provides undefined when globalConfig.watch is not strictly false ($label)',
		async ({ configWatch, globalWatch }): Promise<void> => {
			await withIsolatedTemplateEnv(async (): Promise<void> => {
				const parentTempDir = await makeTempDirectory('d1-template-watch-skip-');
				let prepareCalls = 0;
				const runSetup = createE2eHostD1TemplateGlobalSetup({
					repositoryRoot,
					parentTempDir,
					prepare: async (): Promise<string> => {
						prepareCalls += 1;
						throw new Error('prepare must not run in watch mode');
					},
				});
				const { project, provided } = createFakeProject({
					configWatch,
					...(globalWatch === undefined ? {} : { globalWatch }),
				});
				const teardown = await runSetup(project);
				await teardown();

				expect(prepareCalls).toBe(0);
				expect(provided).toEqual([undefined]);
				expect(await readdir(parentTempDir)).toEqual([]);
			});
		},
	);

	it('activates template preparation on local TTY one-shot runs where project.config.watch is true and globalConfig.watch is false', async (): Promise<void> => {
		await withIsolatedTemplateEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('d1-template-local-tty-');
			let prepareCalls = 0;
			const runSetup = createE2eHostD1TemplateGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (_root, targetDirectory): Promise<string> => {
					prepareCalls += 1;
					const manifestPath = path.join(targetDirectory, 'd1-template-manifest.json');
					await writeFile(manifestPath, '{"version":1}\n', { mode: 0o600, flag: 'wx' });
					return manifestPath;
				},
			});
			const { project, provided } = createFakeProject({ configWatch: true, globalWatch: false });
			const teardown = await runSetup(project);
			let tempDir: string | undefined;
			try {
				expect(prepareCalls).toBe(1);
				expect(provided).toHaveLength(1);
				const manifestPath = provided[0];
				expect(manifestPath).toBeTypeOf('string');
				if (manifestPath === undefined) throw new Error('Expected provided manifest path');
				tempDir = path.dirname(manifestPath);
			} finally {
				await teardown();
			}

			expect(provided).toEqual([provided[0], undefined]);
			if (tempDir !== undefined) {
				await expect(access(tempDir)).rejects.toThrow(/ENOENT/u);
			}
		});
	});

	it('disables template preparation when SWITCHBOARD_DISABLE_D1_TEMPLATE=1', async (): Promise<void> => {
		await withIsolatedTemplateEnv(async (): Promise<void> => {
			process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE = '1';
			const parentTempDir = await makeTempDirectory('d1-template-disable-skip-');
			let prepareCalls = 0;
			const runSetup = createE2eHostD1TemplateGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					prepareCalls += 1;
					throw new Error('prepare must not run when disabled');
				},
			});
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const teardown = await runSetup(project);
			await teardown();

			expect(prepareCalls).toBe(0);
			expect(provided).toEqual([undefined]);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});

	it('disables template preparation when SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE is explicitly set', async (): Promise<void> => {
		await withIsolatedTemplateEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('d1-template-env-skip-');
			process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE = path.join(
				parentTempDir,
				'external-manifest.json',
			);
			let prepareCalls = 0;
			const runSetup = createE2eHostD1TemplateGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					prepareCalls += 1;
					throw new Error('prepare must not run when external manifest env is set');
				},
			});
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const teardown = await runSetup(project);
			await teardown();

			expect(prepareCalls).toBe(0);
			expect(provided).toEqual([undefined]);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});

	it('prepares the D1 template in a 0o700 temp directory, provides its manifest path without mutating process.env, and cleans up on teardown', async (): Promise<void> => {
		await withIsolatedTemplateEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('d1-template-setup-parent-');
			const envBefore = { ...process.env };
			let receivedRepoRoot: string | undefined;
			let receivedTargetDir: string | undefined;
			const runSetup = createE2eHostD1TemplateGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (root, targetDirectory): Promise<string> => {
					receivedRepoRoot = root;
					receivedTargetDir = targetDirectory;
					const manifestPath = path.join(targetDirectory, 'd1-template-manifest.json');
					await writeFile(manifestPath, '{"version":1}\n', { mode: 0o600, flag: 'wx' });
					return manifestPath;
				},
			});
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const teardown = await runSetup(project);
			let tempDir: string | undefined;
			try {
				expect(receivedRepoRoot).toBe(repositoryRoot);
				expect(receivedTargetDir).toBeDefined();
				expect(provided).toHaveLength(1);
				const manifestPath = provided[0];
				expect(manifestPath).toBeTypeOf('string');
				if (manifestPath === undefined) throw new Error('Expected provided manifest path');
				tempDir = path.dirname(manifestPath);
				expect(tempDir).toBe(receivedTargetDir);
				expect(path.basename(tempDir)).toMatch(/^switchboard-e2e-d1-template-/u);
				expect(process.env).toEqual(envBefore);

				const dirStats = await lstat(tempDir);
				expect(dirStats.isDirectory()).toBe(true);
				expect(dirStats.mode & 0o777).toBe(0o700);

				const manifestStats = await lstat(manifestPath);
				expect(manifestStats.isFile()).toBe(true);
				expect(manifestStats.mode & 0o777).toBe(0o600);
			} finally {
				await teardown();
			}

			expect(provided).toEqual([provided[0], undefined]);
			expect(process.env).toEqual(envBefore);
			if (tempDir !== undefined) {
				await expect(access(tempDir)).rejects.toThrow(/ENOENT/u);
			}
		});
	});

	it('cleans up the created temp directory and provides nothing if prepare throws', async (): Promise<void> => {
		await withIsolatedTemplateEnv(async (): Promise<void> => {
			const parentTempDir = await makeTempDirectory('d1-template-error-parent-');
			const { project, provided } = createFakeProject({ configWatch: false, globalWatch: false });
			const runSetup = createE2eHostD1TemplateGlobalSetup({
				repositoryRoot,
				parentTempDir,
				prepare: async (): Promise<string> => {
					throw new Error('simulated D1 template prepare failure');
				},
			});

			await expect(runSetup(project)).rejects.toThrow('simulated D1 template prepare failure');
			expect(provided).toEqual([]);
			expect(await readdir(parentTempDir)).toEqual([]);
		});
	});
});
