import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	parseReleaseVersion,
	renderNpmPackageVersion,
	updateReleaseFiles,
} from './set-release-version.ts';

describe('release version rendering', () => {
	it('accepts stable semantic versions and rejects ranges or prereleases', () => {
		expect(parseReleaseVersion('0.0.139')).toBe('0.0.139');
		expect(() => parseReleaseVersion('v0.0.139')).toThrow('stable semantic version');
		expect(() => parseReleaseVersion('0.0.139-beta.1')).toThrow('stable semantic version');
		expect(() => parseReleaseVersion('^0.0.139')).toThrow('stable semantic version');
	});

	it('updates one npm package version without changing workspace dependency protocols', () => {
		const renderedManifest = renderNpmPackageVersion(
			`${JSON.stringify(
				{
					name: '@agent-collaboration/example',
					version: '0.0.138',
					dependencies: { '@agent-vm/managed-vm': 'workspace:*' },
				},
				null,
				'\t',
			)}\n`,
			'0.0.139',
		);

		expect(JSON.parse(renderedManifest)).toEqual({
			name: '@agent-collaboration/example',
			version: '0.0.139',
			dependencies: { '@agent-vm/managed-vm': 'workspace:*' },
		});
		expect(renderedManifest.endsWith('\n')).toBe(true);
	});

	it('updates every publishable package manifest while leaving private packages unchanged', async () => {
		const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'agent-vm-release-version-'));
		try {
			await Promise.all([
				mkdir(path.join(fixtureRoot, 'packages', 'public-package'), { recursive: true }),
				mkdir(path.join(fixtureRoot, 'packages', 'private-package'), { recursive: true }),
			]);
			await Promise.all([
				writeFile(
					path.join(fixtureRoot, 'packages', 'public-package', 'package.json'),
					'{"name":"@agent-collaboration/public-package","version":"0.0.138"}\n',
				),
				writeFile(
					path.join(fixtureRoot, 'packages', 'private-package', 'package.json'),
					'{"name":"@agent-collaboration/private-package","version":"0.0.138","private":true}\n',
				),
			]);

			await updateReleaseFiles(fixtureRoot, '0.0.139');

			const [publicManifest, privateManifest] = await Promise.all([
				readFile(path.join(fixtureRoot, 'packages', 'public-package', 'package.json'), 'utf8'),
				readFile(path.join(fixtureRoot, 'packages', 'private-package', 'package.json'), 'utf8'),
			]);
			expect(JSON.parse(publicManifest)).toMatchObject({ version: '0.0.139' });
			expect(JSON.parse(privateManifest)).toMatchObject({ version: '0.0.138' });
		} finally {
			await rm(fixtureRoot, { recursive: true, force: true });
		}
	});
});
