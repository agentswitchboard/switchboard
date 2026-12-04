import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	prebuiltProofBundleManifestEnvVar,
	preparePrebuiltProofBundles,
} from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';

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
): () => Promise<() => Promise<void>> {
	const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
	const prepare = options.prepare ?? preparePrebuiltProofBundles;

	return async (): Promise<() => Promise<void>> => {
		if (
			process.env.AUTH_PROOF_MANIFEST_FILE !== undefined ||
			process.env[prebuiltProofBundleManifestEnvVar] !== undefined
		) {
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
		process.env[prebuiltProofBundleManifestEnvVar] = manifestPath;
		return async (): Promise<void> => {
			if (process.env[prebuiltProofBundleManifestEnvVar] === manifestPath)
				delete process.env[prebuiltProofBundleManifestEnvVar];
			await rm(tempDir, { recursive: true, force: true });
		};
	};
}

export const setup: () => Promise<() => Promise<void>> = createE2eHostProofBundlesGlobalSetup();
