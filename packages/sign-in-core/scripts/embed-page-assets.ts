import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const generatedDirectory = new URL('../__generated__/', import.meta.url);
const switchboardUiFontsDirectory = new URL('../../switchboard-ui/dist/fonts/', import.meta.url);

function fingerprintOf(contents: string | Uint8Array): string {
	return createHash('sha256').update(contents).digest('hex').slice(0, 16);
}

const interFontBytes = await readFile(
	new URL('inter-latin-wght-normal.woff2', switchboardUiFontsDirectory),
);
const jetbrainsMonoFontBytes = await readFile(
	new URL('jetbrains-mono-latin-wght-normal.woff2', switchboardUiFontsDirectory),
);
const interFontPath = `/assets/fonts/inter-${fingerprintOf(interFontBytes)}.woff2`;
const jetbrainsMonoFontPath = `/assets/fonts/jetbrains-mono-${fingerprintOf(jetbrainsMonoFontBytes)}.woff2`;

const rawStylesheet = await readFile(new URL('sign-in.css', generatedDirectory), 'utf8');
const stylesheet = rawStylesheet
	.replaceAll('__SB_FONT_INTER__', interFontPath)
	.replaceAll('__SB_FONT_JETBRAINS_MONO__', jetbrainsMonoFontPath);

const signInPagesIsland = await readFile(
	new URL('islands/sign-in-pages-island.js', generatedDirectory),
	'utf8',
);

// Bundle the build artifacts as text/base64: neither host reads files at runtime to serve them.
await writeFile(
	new URL('sign-in-page-assets.js', generatedDirectory),
	[
		`export const signInStylesheet = ${JSON.stringify(stylesheet)};`,
		`export const signInStylesheetPath = "/assets/sign-in-${fingerprintOf(stylesheet)}.css";`,
		`export const signInPagesIsland = ${JSON.stringify(signInPagesIsland)};`,
		`export const signInPagesIslandPath = "/assets/sign-in-pages-${fingerprintOf(signInPagesIsland)}.js";`,
		`export const interFontBase64 = ${JSON.stringify(interFontBytes.toString('base64'))};`,
		`export const interFontPath = ${JSON.stringify(interFontPath)};`,
		`export const jetbrainsMonoFontBase64 = ${JSON.stringify(jetbrainsMonoFontBytes.toString('base64'))};`,
		`export const jetbrainsMonoFontPath = ${JSON.stringify(jetbrainsMonoFontPath)};`,
		'',
	].join('\n'),
);
await writeFile(
	new URL('sign-in-page-assets.d.ts', generatedDirectory),
	[
		'export declare const signInStylesheet: string;',
		'export declare const signInStylesheetPath: string;',
		'export declare const signInPagesIsland: string;',
		'export declare const signInPagesIslandPath: string;',
		'export declare const interFontBase64: string;',
		'export declare const interFontPath: string;',
		'export declare const jetbrainsMonoFontBase64: string;',
		'export declare const jetbrainsMonoFontPath: string;',
		'',
	].join('\n'),
);
