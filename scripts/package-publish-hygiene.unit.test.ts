import { hash } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { expect, it } from 'vitest';
import { z } from 'zod';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const author = 'Shravan Sunder, doing business as AskLuna';
const publicPackages = new Map([
	['packages/agent-portal-sdk/package.json', '@agent-collaboration/agent-portal-sdk'],
	['packages/config-contracts/package.json', '@agent-collaboration/config-contracts'],
	['packages/oauth-broker-contracts/package.json', '@agent-collaboration/oauth-broker-contracts'],
	['packages/tool-access/package.json', '@agent-collaboration/tool-access'],
]);
const pythonSdk = 'python/agent-vm-agent-portal-sdk/pyproject.toml';
const fontLicense = 'LICENSES/OFL-1.1.txt';
const pullRequestTemplate = '.github/PULL_REQUEST_TEMPLATE.md';
const recipientScope = `Recipients of software distributed by ${author}, receive rights to your contributions strictly under the license applicable to the relevant repository or package.`;
const assent = `I have read and agree to the [Contributor License Agreement](/CLA.md). I understand that ${author}, needs certain rights from me in order to maintain, distribute, and license Switchboard. As a contributor I retain all rights, title and interest in and to my contributions, and by keeping this boilerplate intact I grant those rights as described in the CLA.`;

function collectPackagePublishHygieneViolations(path: string, source: string): string[] {
	const violations: string[] = [];
	if (path.endsWith('package.json')) {
		const manifest = z.record(z.string(), z.unknown()).parse(JSON.parse(source));
		const publicName = publicPackages.get(path);
		if (manifest.author !== author) violations.push('author');
		if (manifest.private !== (publicName === undefined)) violations.push('private');
		if (publicName !== undefined && manifest.name !== publicName) violations.push('name');
		const expectedConfig = publicName === undefined ? undefined : { access: 'public' };
		if (!isDeepStrictEqual(manifest.publishConfig, expectedConfig))
			violations.push('publishConfig');
	}
	if (path === pythonSdk) {
		const project = source.split(/^\[project\]$/mu)[1]?.split(/^\[/mu)[0];
		const authors = project?.match(/^authors\s*=\s*\[([^\]]*)\]/mu)?.[1];
		if (!authors?.includes(`{ name = "${author}"`)) violations.push('authors');
	}
	if (
		(path.endsWith('package.json') || path.endsWith('pyproject.toml')) &&
		source.includes('FSL-1.1-ALv2')
	) {
		violations.push('premature license');
	}
	if (path === 'LICENSE' && source.split('\n')[0] !== `Copyright (C) 2025-2026 ${author}`) {
		violations.push('copyright');
	}
	// Pin the OFL text from @fontsource-variable/inter 5.3.0, excluding its font-specific notice.
	if (
		path === fontLicense &&
		(!source.startsWith(
			'-----------------------------------------------------------\nSIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n',
		) ||
			hash('sha256', source) !== 'ebc109078c06f79af74cf2b27454c262830d12a65749f0e2bf25d1ac1db7a02a')
	) {
		violations.push('font license');
	}
	if (path === 'CLA.md') {
		if (
			!source.includes(`You grant to ${author}, and his successors and assigns,`) ||
			!source.includes(recipientScope)
		) {
			violations.push('recipient scope');
		}
		if (/recipients of software distributed as Switchboard/iu.test(source))
			violations.push('legacy grant');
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
		'pyproject.toml',
		pythonSdk,
		'LICENSE',
		fontLicense,
		'CLA.md',
		pullRequestTemplate,
	];
	const failures: string[] = [];
	for (const path of paths) {
		const absolutePath = join(repositoryRoot, path);
		const source = existsSync(absolutePath) ? readFileSync(absolutePath, 'utf8') : '';
		for (const violation of collectPackagePublishHygieneViolations(
			path,
			source.replaceAll('\r\n', '\n'),
		)) {
			failures.push(`${path}: ${violation}`);
		}
	}
	expect(failures).toEqual([]);
});

const sdkPath = 'packages/tool-access/package.json';
const sdkManifest = {
	name: '@agent-collaboration/tool-access',
	private: false,
	publishConfig: { access: 'public' },
	author,
};
const internalPath = 'packages/tool-engine/package.json';
const internalManifest = { name: '@agent-collaboration/tool-engine', private: true, author };

it.each([
	[internalPath, { ...internalManifest, publishConfig: { access: 'public' } }, 'publishConfig'],
	[internalPath, { ...internalManifest, private: false }, 'private'],
	['package.json', { private: undefined, author }, 'private'],
	[sdkPath, { ...sdkManifest, private: true }, 'private'],
	[sdkPath, { ...sdkManifest, private: undefined }, 'private'],
	[sdkPath, { ...sdkManifest, name: internalManifest.name }, 'name'],
	[sdkPath, { ...sdkManifest, publishConfig: undefined }, 'publishConfig'],
	[sdkPath, { ...sdkManifest, publishConfig: { access: 'restricted' } }, 'publishConfig'],
	[sdkPath, { ...sdkManifest, author: undefined }, 'author'],
	[internalPath, { ...internalManifest, author: 'Shravan Sunder' }, 'author'],
	[sdkPath, { ...sdkManifest, license: 'FSL-1.1-ALv2' }, 'premature license'],
])('rejects invalid metadata in %s (%#)', (path: string, manifest: object, issue: string): void => {
	expect(collectPackagePublishHygieneViolations(path, JSON.stringify(manifest))).toEqual([issue]);
});

it.each([
	[pythonSdk, `[project]\nname = "${author}"\nauthors = [{ name = "Shravan Sunder" }]`, 'authors'],
	[
		pythonSdk,
		`[project]\nauthors = [{ name = "${author}" }]\nlicense = "FSL-1.1-ALv2"`,
		'premature license',
	],
	['CLA.md', `You grant to ${author}, and his successors and assigns,`, 'recipient scope'],
	[
		'CLA.md',
		`You grant to ${author}, and his successors and assigns, ... ${recipientScope}\nYou grant to Shravan Sunder and to recipients of software distributed as Switchboard a license to sublicense your contributions.`,
		'legacy grant',
	],
	[
		pullRequestTemplate,
		'I understand that Shravan Sunder and recipients of software distributed as Switchboard need certain rights from me.',
		'CLA assent',
	],
	[fontLicense, '', 'font license'],
	[fontLicense, 'SIL OPEN FONT LICENSE Version 1.0', 'font license'],
	['LICENSE', '', 'copyright'],
	[
		'LICENSE',
		`Copyright (C) 2025-2026 Shravan Sunder\nCopyright (C) 2025-2026 ${author}`,
		'copyright',
	],
])('rejects invalid wording in %s (%#)', (path: string, source: string, issue: string): void => {
	expect(collectPackagePublishHygieneViolations(path, source)).toEqual([issue]);
});
