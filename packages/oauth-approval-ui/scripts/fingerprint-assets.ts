import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { build } from 'esbuild';

function fingerprint(bytes: Uint8Array | string): string {
	return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

const packageRoot = path.resolve(import.meta.dirname, '..');
const generatedDirectory = path.join(packageRoot, '__generated__');
const switchboardUiFontsDirectory = path.resolve(
	packageRoot,
	'..',
	'switchboard-ui',
	'dist',
	'fonts',
);
await mkdir(generatedDirectory, { recursive: true });

const interFontBytes = await readFile(
	path.join(switchboardUiFontsDirectory, 'inter-latin-wght-normal.woff2'),
);
const jetbrainsMonoFontBytes = await readFile(
	path.join(switchboardUiFontsDirectory, 'jetbrains-mono-latin-wght-normal.woff2'),
);
const interFontAssetName = `fonts/inter-${fingerprint(interFontBytes)}.woff2`;
const jetbrainsMonoFontAssetName = `fonts/jetbrains-mono-${fingerprint(jetbrainsMonoFontBytes)}.woff2`;

const browserBuild = await build({
	bundle: true,
	entryPoints: [path.join(packageRoot, 'src', 'browser', 'entry.tsx')],
	format: 'esm',
	jsx: 'automatic',
	jsxImportSource: 'react',
	minify: true,
	platform: 'browser',
	sourcemap: false,
	write: false,
});
const browserOutput = browserBuild.outputFiles[0];
if (browserOutput === undefined) throw new Error('OAuth browser asset build produced no output.');
const javascriptText = browserOutput.text;
const javascriptAssetName = `oauth.${fingerprint(browserOutput.contents)}.js`;

const rawStylesheet = await readFile(path.join(generatedDirectory, 'oauth.css'), 'utf8');
const stylesheetText = rawStylesheet
	.replaceAll('__SB_FONT_INTER__', `./${interFontAssetName}`)
	.replaceAll('__SB_FONT_JETBRAINS_MONO__', `./${jetbrainsMonoFontAssetName}`);
const stylesheetAssetName = `oauth.${fingerprint(stylesheetText)}.css`;

// Embed all compiled assets into generated ESM so runtime serving reads memory only (zero node:fs).
await writeFile(
	path.join(generatedDirectory, 'oauth-assets.js'),
	[
		`export const oauthStylesheetAssetName = ${JSON.stringify(stylesheetAssetName)};`,
		`export const oauthStylesheet = ${JSON.stringify(stylesheetText)};`,
		`export const oauthJavascriptAssetName = ${JSON.stringify(javascriptAssetName)};`,
		`export const oauthJavascript = ${JSON.stringify(javascriptText)};`,
		`export const oauthInterFontAssetName = ${JSON.stringify(interFontAssetName)};`,
		`export const oauthInterFontBase64 = ${JSON.stringify(interFontBytes.toString('base64'))};`,
		`export const oauthJetbrainsMonoFontAssetName = ${JSON.stringify(jetbrainsMonoFontAssetName)};`,
		`export const oauthJetbrainsMonoFontBase64 = ${JSON.stringify(jetbrainsMonoFontBytes.toString('base64'))};`,
		'',
	].join('\n'),
	{ encoding: 'utf8', mode: 0o644 },
);

await writeFile(
	path.join(generatedDirectory, 'oauth-assets.d.ts'),
	[
		'export declare const oauthStylesheetAssetName: string;',
		'export declare const oauthStylesheet: string;',
		'export declare const oauthJavascriptAssetName: string;',
		'export declare const oauthJavascript: string;',
		'export declare const oauthInterFontAssetName: string;',
		'export declare const oauthInterFontBase64: string;',
		'export declare const oauthJetbrainsMonoFontAssetName: string;',
		'export declare const oauthJetbrainsMonoFontBase64: string;',
		'',
	].join('\n'),
	{ encoding: 'utf8', mode: 0o644 },
);
