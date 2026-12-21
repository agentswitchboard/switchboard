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
const patentGrant = `You grant to ${author}, and to recipients of software distributed under the applicable repository license, a perpetual, worldwide, non-exclusive, royalty-free, irrevocable patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer your contributions, where such license applies only to patents you own or have the right to license.`;
const dualLicensingNotice = `Each repository and package is distributed under the license specified in its root LICENSE file(s) and package manifest. ${author}, reserves the right to offer the software under additional commercial or proprietary licenses, enabled by the sublicensing rights granted above. Contributors always retain full copyright ownership and can use their own contributions for any purpose.

This agreement covers contributions made under it going forward. It does not apply retroactively to older third-party contributions or withdraw existing open-source grants.`;
const assent = `I have read and agree to the [Contributor License Agreement](/CLA.md). I understand that ${author}, needs certain rights from me in order to maintain, distribute, and license Switchboard. As a contributor I retain all rights, title and interest in and to my contributions, and by keeping this boilerplate intact I grant those rights as described in the CLA.`;

function collectPackagePublishHygieneViolations(path: string, source: string): string[] {
	const violations: string[] = [];
	const isNpmManifest = path.endsWith('package.json');
	const hasPrematureLicense =
		(isNpmManifest || path.endsWith('pyproject.toml')) && source.includes('FSL-1.1-ALv2');
	if (isNpmManifest) {
		const manifest = z.record(z.string(), z.unknown()).parse(JSON.parse(source));
		const publicName = publicPackages.get(path);
		if (manifest.author !== author) violations.push('author');
		if (manifest.license !== 'AGPL-3.0-only' && !hasPrematureLicense) violations.push('license');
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
		if (!project?.split('\n').includes('license = "AGPL-3.0-only"') && !hasPrematureLicense)
			violations.push('license');
	}
	if (hasPrematureLicense) violations.push('premature license');
	if (path === 'LICENSE' && source.split('\n')[0] !== `Copyright (C) 2025-2026 ${author}`) {
		violations.push('copyright');
	}
	// Pin the OFL text from @fontsource-variable/inter 5.3.0, excluding its font-specific notice.
	if (
		path === fontLicense &&
		(!source.startsWith(
			'-----------------------------------------------------------\nSIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n',
		) ||
			hash('sha512', source) !==
				'1cea289c2812ecfbe4906b30d480b64e87cf532547f6bd375c6995aed46608dbbcb083852830eed5a42dd9533b779efb94ed5193373277ca26880770ec480252')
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
	license: 'AGPL-3.0-only',
	private: false,
	publishConfig: { access: 'public' },
	author,
};
const internalPath = 'packages/tool-engine/package.json';
const internalManifest = {
	name: '@agent-collaboration/tool-engine',
	private: true,
	author,
	license: 'AGPL-3.0-only',
};

it.each([
	[internalPath, { ...internalManifest, publishConfig: { access: 'public' } }, 'publishConfig'],
	[internalPath, { ...internalManifest, private: false }, 'private'],
	['package.json', { private: undefined, author, license: 'AGPL-3.0-only' }, 'private'],
	['package.json', { private: true, author }, 'license'],
	[sdkPath, { ...sdkManifest, license: 'Apache-2.0' }, 'license'],
	[internalPath, { ...internalManifest, license: undefined }, 'license'],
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

const pythonProject = `[project]\nauthors = [{ name = "${author}" }]`;
const claFixture = `You grant to ${author}, and his successors and assigns, ... ${recipientScope}

**2. Patent Grant**

${patentGrant}

### Dual Licensing Notice

${dualLicensingNotice}`;

it.each([
	[
		pythonSdk,
		`[project]\nname = "${author}"\nauthors = [{ name = "Shravan Sunder" }]\nlicense = "AGPL-3.0-only"`,
		'authors',
	],
	[pythonSdk, `${pythonProject}\n[tool.example]\nlicense = "AGPL-3.0-only"`, 'license'],
	[pythonSdk, `${pythonProject}\nlicense = "MIT"`, 'license'],
	[pythonSdk, `${pythonProject}\nlicense = "FSL-1.1-ALv2"`, 'premature license'],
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
	[fontLicense, '', 'font license'],
	[fontLicense, 'SIL OPEN FONT LICENSE Version 1.0', 'font license'],
	[
		fontLicense,
		'-----------------------------------------------------------\nSIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\nTruncated',
		'font license',
	],
	['LICENSE', '', 'copyright'],
	[
		'LICENSE',
		`Copyright (C) 2025-2026 Shravan Sunder\nCopyright (C) 2025-2026 ${author}`,
		'copyright',
	],
])('rejects invalid wording in %s (%#)', (path: string, source: string, issue: string): void => {
	expect(collectPackagePublishHygieneViolations(path, source)).toEqual([issue]);
});
