import { hash } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	collectPackedApacheSdkTarballViolations,
	type PackedApacheSdkFile,
} from './verify-apache-sdk-closure.ts';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const author = 'Shravan Sunder, doing business as AskLuna';
const publicPackages = new Map([
	['packages/agent-portal-sdk/package.json', '@agent-collaboration/agent-portal-sdk'],
	['packages/config-contracts/package.json', '@agent-collaboration/config-contracts'],
	['packages/oauth-broker-contracts/package.json', '@agent-collaboration/oauth-broker-contracts'],
	['packages/tool-access/package.json', '@agent-collaboration/tool-access'],
]);
const pythonSdk = 'python/agent-vm-agent-portal-sdk/pyproject.toml';
const licenseIndex = 'LICENSES/README.md';
const fslSha512 =
	'd33dbf8df8836b79cd0e9cb5c6b6d7b3b83aea19f249a9bcacc7b9d8592e5f20bf6e731f72a9ec6092f8cd9d55ad4f2e489595d6107fedccaa5b60b73a1281d9';
const apacheSha512 =
	'dc6b68d13b8cf959644b935f1192b02c71aa7a5cf653bd43b4480fa89eec8d4d3f16a2278ec8c3b40ab1fdb233b3173a78fd83590d6f739e0c9e8ff56c282557';
const licenseTextDigests = new Map([
	['LICENSE', fslSha512],
	['LICENSES/FSL-1.1-ALv2.txt', fslSha512],
	['LICENSES/Apache-2.0.txt', apacheSha512],
	[
		'LICENSES/OFL-1.1.txt',
		'1cea289c2812ecfbe4906b30d480b64e87cf532547f6bd375c6995aed46608dbbcb083852830eed5a42dd9533b779efb94ed5193373277ca26880770ec480252',
	],
	['packages/agent-portal-sdk/LICENSE', apacheSha512],
	['packages/config-contracts/LICENSE', apacheSha512],
	['packages/oauth-broker-contracts/LICENSE', apacheSha512],
	['packages/tool-access/LICENSE', apacheSha512],
	['python/agent-vm-agent-portal-sdk/LICENSE', apacheSha512],
]);
const licenseIndexEntries = [
	...publicPackages.values(),
	'agent-vm-agent-portal-sdk',
	'FSL-1.1-ALv2.txt',
	'Apache-2.0.txt',
];
const pullRequestTemplate = '.github/PULL_REQUEST_TEMPLATE.md';
const recipientScope = `Recipients of software distributed by ${author}, receive rights to your contributions strictly under the license applicable to the relevant repository or package.`;
const patentGrant = `You grant to ${author}, and to recipients of software distributed under the applicable repository license, a perpetual, worldwide, non-exclusive, royalty-free, irrevocable patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer your contributions, where such license applies only to patents you own or have the right to license.`;
const dualLicensingNotice = `Each repository and package is distributed under the license specified in its root LICENSE file(s) and package manifest. ${author}, reserves the right to offer the software under additional commercial or proprietary licenses, enabled by the sublicensing rights granted above. Contributors always retain full copyright ownership and can use their own contributions for any purpose.

This agreement covers contributions made under it going forward. It does not apply retroactively to older third-party contributions or withdraw existing open-source grants.`;
const assent = `I have read and agree to the [Contributor License Agreement](/CLA.md). I understand that ${author}, needs certain rights from me in order to maintain, distribute, and license Switchboard. As a contributor I retain all rights, title and interest in and to my contributions, and by keeping this boilerplate intact I grant those rights as described in the CLA.`;

function declaresFslWorkspacePackage(manifest: Readonly<Record<string, unknown>>): boolean {
	const apachePackages = new Set(publicPackages.values());
	return ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'].some(
		(field) => {
			// A requirement can rename a package, so the whole entry is searched for workspace names.
			const names = JSON.stringify(manifest[field] ?? {}).match(/@agent-collaboration\/[\w-]+/gu);
			return names?.some((name) => !apachePackages.has(name)) ?? false;
		},
	);
}

function collectNpmManifestViolations(path: string, source: string): readonly string[] {
	const violations: string[] = [];
	const manifest = z.record(z.string(), z.unknown()).parse(JSON.parse(source));
	const publicName = publicPackages.get(path);
	if (manifest.author !== author) violations.push('author');
	if (manifest.license !== (publicName === undefined ? 'FSL-1.1-ALv2' : 'Apache-2.0'))
		violations.push('license');
	if (manifest.private !== (publicName === undefined)) violations.push('private');
	const expectedConfig = publicName === undefined ? undefined : { access: 'public' };
	if (!isDeepStrictEqual(manifest.publishConfig, expectedConfig)) violations.push('publishConfig');
	if (publicName === undefined) return violations;
	if (manifest.name !== publicName) violations.push('name');
	if (!Array.isArray(manifest.files) || !manifest.files.includes('LICENSE'))
		violations.push('files');
	if (declaresFslWorkspacePackage(manifest)) violations.push('FSL dependency');
	return violations;
}

function collectPythonManifestViolations(source: string): readonly string[] {
	const violations: string[] = [];
	const project = source.split(/^\[project\]$/mu)[1]?.split(/^\[/mu)[0];
	const authors = project?.match(/^authors\s*=\s*\[([^\]]*)\]/mu)?.[1];
	const lines = project?.split('\n') ?? [];
	if (!authors?.includes(`{ name = "${author}"`)) violations.push('authors');
	if (!lines.includes('license = "Apache-2.0"')) violations.push('license');
	if (!lines.includes('license-files = ["LICENSE"]')) violations.push('license-files');
	return violations;
}

export function collectPackagePublishHygieneViolations(
	path: string,
	source: string,
): readonly string[] {
	const licenseDigest = licenseTextDigests.get(path);
	if (licenseDigest !== undefined)
		return hash('sha512', source) === licenseDigest ? [] : ['license text'];
	if (path.endsWith('package.json')) return collectNpmManifestViolations(path, source);
	return collectProseHygieneViolations(path, source.replaceAll('\r\n', '\n'));
}

function collectProseHygieneViolations(path: string, source: string): readonly string[] {
	if (path === pythonSdk) return collectPythonManifestViolations(source);
	if (path === licenseIndex)
		return licenseIndexEntries
			.filter((entry) => !source.includes(entry))
			.map((entry) => `license index: ${entry}`);
	const violations: string[] = [];
	if (path === 'CLA.md') {
		if (
			!source.includes(`You grant to ${author}, and his successors and assigns,`) ||
			!source.includes(recipientScope)
		) {
			violations.push('recipient scope');
		}
		if (/recipients of software distributed as Switchboard/iu.test(source))
			violations.push('legacy grant');
		if (!source.includes(`**2. Patent Grant**\n\n${patentGrant}`)) violations.push('patent grant');
		if (!source.includes(`### Dual Licensing Notice\n\n${dualLicensingNotice}`))
			violations.push('dual licensing notice');
	}
	if (path === pullRequestTemplate && !source.includes(assent)) violations.push('CLA assent');
	return violations;
}

it('limits public packages to the four SDKs and contracts and checks repository notices', (): void => {
	const packages = globSync('packages/*/package.json', { cwd: repositoryRoot }).map(
		(path: string): string => path.split(sep).join('/'),
	);
	expect(packages).toHaveLength(25);
	expect(packages).toEqual(expect.arrayContaining([...publicPackages.keys()]));
	const paths = [
		'package.json',
		...packages,
		pythonSdk,
		...licenseTextDigests.keys(),
		licenseIndex,
		'CLA.md',
		pullRequestTemplate,
	];
	const failures: string[] = [];
	for (const path of paths) {
		const absolutePath = join(repositoryRoot, path);
		const source = existsSync(absolutePath) ? readFileSync(absolutePath, 'utf8') : '';
		for (const violation of collectPackagePublishHygieneViolations(path, source)) {
			failures.push(`${path}: ${violation}`);
		}
	}
	expect(failures).toEqual([]);
});

const sdkPath = 'packages/tool-access/package.json';
const sdkManifest = {
	name: '@agent-collaboration/tool-access',
	license: 'Apache-2.0',
	private: false,
	publishConfig: { access: 'public' },
	author,
	files: ['LICENSE', 'dist'],
	dependencies: { '@agent-collaboration/oauth-broker-contracts': 'workspace:*', zod: '^4.4.3' },
};
const internalPath = 'packages/tool-engine/package.json';
const internalManifest = {
	name: '@agent-collaboration/tool-engine',
	private: true,
	author,
	license: 'FSL-1.1-ALv2',
};

it.each([
	[sdkPath, sdkManifest],
	[internalPath, internalManifest],
	[
		internalPath,
		{ ...internalManifest, dependencies: { '@agent-collaboration/tool-host-core': 'workspace:*' } },
	],
])('accepts valid metadata in %s (%#)', (path: string, manifest: object): void => {
	expect(collectPackagePublishHygieneViolations(path, JSON.stringify(manifest))).toEqual([]);
});

it.each([
	[internalPath, { ...internalManifest, publishConfig: { access: 'public' } }, 'publishConfig'],
	[internalPath, { ...internalManifest, private: false }, 'private'],
	['package.json', { private: undefined, author, license: 'FSL-1.1-ALv2' }, 'private'],
	['package.json', { private: true, author }, 'license'],
	['package.json', { private: true, author, license: 'AGPL-3.0-only' }, 'license'],
	[internalPath, { ...internalManifest, license: undefined }, 'license'],
	[internalPath, { ...internalManifest, license: 'AGPL-3.0-only' }, 'license'],
	[internalPath, { ...internalManifest, license: 'Apache-2.0' }, 'license'],
	[sdkPath, { ...sdkManifest, license: 'AGPL-3.0-only' }, 'license'],
	[sdkPath, { ...sdkManifest, files: ['dist'] }, 'files'],
	...['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'].map(
		(field): [string, object, string] => [
			sdkPath,
			{ ...sdkManifest, [field]: { '@agent-collaboration/tool-engine': 'workspace:*' } },
			'FSL dependency',
		],
	),
	[
		sdkPath,
		{ ...sdkManifest, dependencies: { engine: 'workspace:@agent-collaboration/tool-engine@*' } },
		'FSL dependency',
	],
	[sdkPath, { ...sdkManifest, private: true }, 'private'],
	[sdkPath, { ...sdkManifest, private: undefined }, 'private'],
	[sdkPath, { ...sdkManifest, name: internalManifest.name }, 'name'],
	[sdkPath, { ...sdkManifest, publishConfig: undefined }, 'publishConfig'],
	[sdkPath, { ...sdkManifest, publishConfig: { access: 'restricted' } }, 'publishConfig'],
	[sdkPath, { ...sdkManifest, author: undefined }, 'author'],
	[internalPath, { ...internalManifest, author: 'Shravan Sunder' }, 'author'],
	[sdkPath, { ...sdkManifest, license: 'FSL-1.1-ALv2' }, 'license'],
])('rejects invalid metadata in %s (%#)', (path: string, manifest: object, issue: string): void => {
	expect(collectPackagePublishHygieneViolations(path, JSON.stringify(manifest))).toEqual([issue]);
});

const pythonProject = `[project]\nauthors = [{ name = "${author}" }]`;
const pythonLicenseFiles = 'license-files = ["LICENSE"]';

function repositoryText(path: string): string {
	return readFileSync(join(repositoryRoot, path), 'utf8');
}

const sdkIndexGap = '@agent-collaboration/agent-portal-sdk';
const fslText = repositoryText('LICENSE');
const apacheText = repositoryText('LICENSES/Apache-2.0.txt');
const claFixture = `You grant to ${author}, and his successors and assigns, ... ${recipientScope}

**2. Patent Grant**

${patentGrant}

### Dual Licensing Notice

${dualLicensingNotice}`;

it.each([
	[
		pythonSdk,
		`[project]\nname = "${author}"\nauthors = [{ name = "Shravan Sunder" }]\nlicense = "Apache-2.0"\n${pythonLicenseFiles}`,
		'authors',
	],
	[
		pythonSdk,
		`${pythonProject}\n${pythonLicenseFiles}\n[tool.example]\nlicense = "Apache-2.0"`,
		'license',
	],
	[pythonSdk, `${pythonProject}\n${pythonLicenseFiles}\nlicense = "AGPL-3.0-only"`, 'license'],
	[pythonSdk, `${pythonProject}\n${pythonLicenseFiles}\nlicense = "FSL-1.1-ALv2"`, 'license'],
	[pythonSdk, `${pythonProject}\nlicense = "Apache-2.0"`, 'license-files'],
	['CLA.md', claFixture.replace(recipientScope, ''), 'recipient scope'],
	[
		'CLA.md',
		claFixture.replace('irrevocable patent license', 'revocable patent license'),
		'patent grant',
	],
	[
		'CLA.md',
		claFixture.replace('commercial or proprietary licenses', 'commercial licenses'),
		'dual licensing notice',
	],
	[
		'CLA.md',
		claFixture.replace('does not apply retroactively', 'applies retroactively'),
		'dual licensing notice',
	],
	[
		'CLA.md',
		`${claFixture}\nYou grant to Shravan Sunder and to recipients of software distributed as Switchboard a license to sublicense your contributions.`,
		'legacy grant',
	],
	[
		pullRequestTemplate,
		'I understand that Shravan Sunder and recipients of software distributed as Switchboard need certain rights from me.',
		'CLA assent',
	],
	[licenseIndex, licenseIndexEntries.slice(1).join('\n'), `license index: ${sdkIndexGap}`],
	['LICENSES/OFL-1.1.txt', 'SIL OPEN FONT LICENSE Version 1.0', 'license text'],
	['LICENSE', '', 'license text'],
	['LICENSE', fslText.replace('2025-2026', '2025-2027'), 'license text'],
	['LICENSE', fslText.replaceAll('\n', '\r\n'), 'license text'],
	['LICENSE', `Licensor: ${author}\nChange Date: 2028-12-23\n${fslText}`, 'license text'],
	['LICENSE', `${fslText}\nThis license covers the server packages.\n`, 'license text'],
	['LICENSE', apacheText, 'license text'],
	['LICENSES/FSL-1.1-ALv2.txt', fslText.trimEnd(), 'license text'],
	['packages/tool-access/LICENSE', '', 'license text'],
	['packages/tool-access/LICENSE', fslText, 'license text'],
	['python/agent-vm-agent-portal-sdk/LICENSE', `${apacheText} `, 'license text'],
])('rejects invalid wording in %s (%#)', (path: string, source: string, issue: string): void => {
	expect(collectPackagePublishHygieneViolations(path, source)).toEqual([issue]);
});

describe('packed Apache-2.0 SDK tarballs', () => {
	const cleanFiles: Readonly<Record<string, string>> = {
		'package.json': JSON.stringify(sdkManifest),
		LICENSE: apacheText,
		'dist/index.js': [
			'//#region src/index.ts',
			"import { grant } from '@agent-collaboration/oauth-broker-contracts';",
			"import { z } from 'zod';",
		].join('\n'),
		'dist/index.d.ts': "export type { Grant } from '@agent-collaboration/oauth-broker-contracts';",
		'dist/index.js.map': JSON.stringify({
			sources: ['../src/index.ts', '../../../node_modules/zod/index.js', null],
		}),
	};

	function auditTarball(changes: Readonly<Record<string, string>>): readonly string[] {
		const files = Object.entries({ ...cleanFiles, ...changes }).map(
			([path, sourceText]): PackedApacheSdkFile => ({ path, sourceText }),
		);
		return collectPackedApacheSdkTarballViolations({ packageName: 'tool-access', files });
	}

	it('accepts Apache-2.0 packages and third-party modules', (): void => {
		expect(auditTarball({})).toEqual([]);
	});

	it.each([
		[
			'package.json',
			JSON.stringify({ ...sdkManifest, license: 'FSL-1.1-ALv2' }),
			'invalid license',
		],
		['package.json', JSON.stringify({ ...sdkManifest, private: true }), 'invalid private'],
		[
			'package.json',
			JSON.stringify({ ...sdkManifest, publishConfig: { access: 'restricted' } }),
			'invalid publishConfig.access',
		],
		['package.json', JSON.stringify({ ...sdkManifest, author: 'Another' }), 'invalid author'],
		['package.json', '{', 'invalid manifest'],
		...['dependencies', 'peerDependencies', 'optionalDependencies'].map(
			(field): [string, string, string] => [
				'package.json',
				JSON.stringify({
					...sdkManifest,
					[field]: { '@agent-collaboration/sign-in-core': '0.0.153' },
				}),
				`declares @agent-collaboration/sign-in-core in ${field}`,
			],
		),
		['LICENSE', fslText, 'not the Apache-2.0 text'],
		['LICENSE', '', 'not the Apache-2.0 text'],
		[
			'dist/index.js',
			"export * from '../../tool-engine/dist/index.js';",
			'imports ../../tool-engine/dist/index.js',
		],
		[
			'dist/index.d.ts',
			"export type Engine = import('../../tool-engine/dist/index.js').Engine;",
			'imports ../../tool-engine/dist/index.js',
		],
		[
			'dist/index.js',
			'//#region ../tool-engine/src/index.ts\nexport const engine = 1;',
			'bundles ../tool-engine/src/index.ts',
		],
		[
			'dist/index.js',
			"// inlined from '@agent-collaboration/sign-in-core'",
			'names @agent-collaboration/sign-in-core',
		],
		[
			'dist/index.js.map',
			JSON.stringify({ sources: ['../src/index.ts', '../../tool-engine/src/index.ts'] }),
			'source map includes ../../tool-engine/src/index.ts',
		],
		[
			'dist/index.js.map',
			JSON.stringify({ sourceRoot: '../../tool-engine', sources: ['src/index.ts'] }),
			'source map includes src/index.ts',
		],
		['dist/index.js.map', '{}', 'invalid source map'],
	])('rejects %s (%#)', (path: string, sourceText: string, issue: string): void => {
		expect(auditTarball({ [path]: sourceText })).toEqual([`tool-access: ${path}: ${issue}`]);
	});

	it('reports each static, dynamic and required FSL package once by name and once by import', (): void => {
		const violations = auditTarball({
			'dist/index.js': [
				"import '@agent-collaboration/tool-engine';",
				"await import('@agent-collaboration/tool-engine');",
				"require('@agent-collaboration/tool-engine');",
			].join('\n'),
		});
		const imported = 'tool-access: dist/index.js: imports @agent-collaboration/tool-engine';
		expect(violations).toEqual([
			'tool-access: dist/index.js: names @agent-collaboration/tool-engine',
			imported,
			imported,
			imported,
		]);
	});

	it('rejects a tarball packed before the build', (): void => {
		expect(
			collectPackedApacheSdkTarballViolations({
				packageName: 'tool-access',
				files: [
					{ path: 'package.json', sourceText: JSON.stringify(sdkManifest) },
					{ path: 'LICENSE', sourceText: apacheText },
				],
			}),
		).toEqual(['tool-access: dist: no emitted JavaScript']);
	});
});
