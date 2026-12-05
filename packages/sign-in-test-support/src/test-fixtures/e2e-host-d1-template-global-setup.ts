import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TestProject } from 'vitest/node';

import { preparePrebuiltLocalD1Template } from '#sign-in-test-support/test-fixtures/local-d1-migration-template';

export const e2eHostPrebuiltD1TemplateProvideKey = 'e2eHostPrebuiltD1TemplateManifestPath' as const;

declare module 'vitest' {
	export interface ProvidedContext {
		e2eHostPrebuiltD1TemplateManifestPath: string | undefined;
	}
}

export interface E2eHostD1TemplateProject {
	readonly config: { readonly watch?: boolean };
	readonly globalConfig: { readonly watch?: boolean };
	readonly provide: (
		key: typeof e2eHostPrebuiltD1TemplateProvideKey,
		value: string | undefined,
	) => void;
}

const defaultRepositoryRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../../..',
);

export function createE2eHostD1TemplateGlobalSetup(
	options: {
		readonly repositoryRoot?: string;
		readonly parentTempDir?: string;
		readonly prepare?: typeof preparePrebuiltLocalD1Template;
	} = {},
): (project: E2eHostD1TemplateProject) => Promise<() => Promise<void>> {
	const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
	const prepare = options.prepare ?? preparePrebuiltLocalD1Template;

	return async (project: E2eHostD1TemplateProject): Promise<() => Promise<void>> => {
		// Vitest 4 keeps `watch` on `globalConfig` and leaves project `config.watch` true on local TTY
		// `vitest run` invocations, so gate strictly on `project.globalConfig.watch`.
		if (
			project.globalConfig.watch !== false ||
			process.env.SWITCHBOARD_D1_TEMPLATE_MANIFEST_FILE !== undefined ||
			process.env.SWITCHBOARD_DISABLE_D1_TEMPLATE === '1'
		) {
			project.provide(e2eHostPrebuiltD1TemplateProvideKey, undefined);
			return async (): Promise<void> => undefined;
		}
		const tempDir = await mkdtemp(
			path.join(options.parentTempDir ?? tmpdir(), 'switchboard-e2e-d1-template-'),
		);
		let manifestPath: string;
		try {
			await chmod(tempDir, 0o700);
			manifestPath = await prepare(repositoryRoot, tempDir);
		} catch (error) {
			await rm(tempDir, { recursive: true, force: true });
			throw error;
		}
		project.provide(e2eHostPrebuiltD1TemplateProvideKey, manifestPath);
		return async (): Promise<void> => {
			project.provide(e2eHostPrebuiltD1TemplateProvideKey, undefined);
			await rm(tempDir, { recursive: true, force: true });
		};
	};
}

const runDefaultSetup = createE2eHostD1TemplateGlobalSetup();

export async function setup(project: TestProject): Promise<() => Promise<void>> {
	return runDefaultSetup(project);
}
