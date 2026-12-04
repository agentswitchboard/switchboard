import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TestProject } from 'vitest/node';

import { preparePrebuiltProofBundles } from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';

export const e2eHostPrebuiltProofBundlesProvideKey =
	'e2eHostPrebuiltProofBundlesManifestPath' as const;

declare module 'vitest' {
	export interface ProvidedContext {
		e2eHostPrebuiltProofBundlesManifestPath: string | undefined;
	}
}

export interface E2eHostProofBundlesProject {
	readonly config: { readonly watch?: boolean };
	readonly globalConfig: { readonly watch?: boolean };
	readonly provide: (
		key: typeof e2eHostPrebuiltProofBundlesProvideKey,
		value: string | undefined,
	) => void;
}

const defaultRepositoryRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../../..',
);

export function createE2eHostProofBundlesGlobalSetup(
	options: {
		readonly repositoryRoot?: string;
		readonly parentTempDir?: string;
		readonly prepare?: typeof preparePrebuiltProofBundles;
	} = {},
): (project: E2eHostProofBundlesProject) => Promise<() => Promise<void>> {
	const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
	const prepare = options.prepare ?? preparePrebuiltProofBundles;

	return async (project: E2eHostProofBundlesProject): Promise<() => Promise<void>> => {
		if (
			project.config.watch !== false ||
			project.globalConfig.watch !== false ||
			process.env.AUTH_PROOF_MANIFEST_FILE !== undefined
		) {
			project.provide(e2eHostPrebuiltProofBundlesProvideKey, undefined);
			return async (): Promise<void> => undefined;
		}
		const tempDir = await mkdtemp(
			path.join(options.parentTempDir ?? tmpdir(), 'switchboard-e2e-proof-bundles-'),
		);
		let manifestPath: string;
		try {
			await chmod(tempDir, 0o700);
			manifestPath = await prepare(repositoryRoot, tempDir);
		} catch (error) {
			await rm(tempDir, { recursive: true, force: true });
			throw error;
		}
		project.provide(e2eHostPrebuiltProofBundlesProvideKey, manifestPath);
		return async (): Promise<void> => {
			project.provide(e2eHostPrebuiltProofBundlesProvideKey, undefined);
			await rm(tempDir, { recursive: true, force: true });
		};
	};
}

const runDefaultSetup = createE2eHostProofBundlesGlobalSetup();

export async function setup(project: TestProject): Promise<() => Promise<void>> {
	return runDefaultSetup(project);
}
