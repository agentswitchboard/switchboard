import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { createPortableContractSchemaManifest } from '../packages/agent-portal-sdk/src/portable-contracts/index.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);
const generatedManifestRelativePath =
	'packages/agent-portal-sdk/portable-contract-schema-manifest.json';

async function writePortalManifest(outputRoot: string): Promise<void> {
	const manifest = createPortableContractSchemaManifest();
	const outputPath = path.join(outputRoot, generatedManifestRelativePath);
	await mkdir(path.dirname(outputPath), { recursive: true });
	await writeFile(outputPath, `${JSON.stringify(manifest, null, '\t')}\n`, 'utf8');
	await execFileAsync(path.join(repositoryRoot, 'node_modules/.bin/oxfmt'), [outputPath]);
}

async function assertPortalManifestIsClean(): Promise<void> {
	const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'agent-vm-portal-contracts-'));
	try {
		await writePortalManifest(temporaryRoot);
		const [checkedIn, generated] = await Promise.all([
			readFile(path.join(repositoryRoot, generatedManifestRelativePath), 'utf8'),
			readFile(path.join(temporaryRoot, generatedManifestRelativePath), 'utf8'),
		]);
		if (checkedIn !== generated) {
			throw new Error(
				`Generated portal contract artifact is stale: ${generatedManifestRelativePath}. Run pnpm generate:portal-contracts.`,
			);
		}
	} finally {
		await rm(temporaryRoot, { force: true, recursive: true });
	}
}

if (process.argv.includes('--check-clean')) {
	await assertPortalManifestIsClean();
} else {
	await writePortalManifest(repositoryRoot);
}
