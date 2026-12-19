import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { signInRouteBundleKeys } from '../src/contracts/sign-in-route-bundles.ts';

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

const topologyStylesheet = await readFile(
	new URL('../../switchboard-ui/dist/topology.css', import.meta.url),
	'utf8',
);
const topologyStylesheetPath = `/assets/topology-${fingerprintOf(topologyStylesheet)}.css`;
const rawStylesheet = await readFile(new URL('sign-in.css', generatedDirectory), 'utf8');
const stylesheet = rawStylesheet
	.replaceAll('__SB_FONT_INTER__', interFontPath)
	.replaceAll('__SB_FONT_JETBRAINS_MONO__', jetbrainsMonoFontPath);

interface EmbeddedScript {
	readonly path: string;
	readonly source: string;
	readonly staticDependencies: readonly string[];
	readonly dynamicDependencies: readonly string[];
}

/**
 * Find actual ESM dependencies without treating strings, comments, or regexps as imports. The
 * bundler writes a lazy chunk's `import()` with a template literal, so both spellings count.
 */
function moduleSpecifiers(
	file: ts.SourceFile,
): readonly { readonly specifier: ts.StringLiteralLike; readonly kind: 'static' | 'dynamic' }[] {
	const specifiers: {
		readonly specifier: ts.StringLiteralLike;
		readonly kind: 'static' | 'dynamic';
	}[] = [];
	function visit(node: ts.Node): void {
		const specifier =
			ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
				? node.moduleSpecifier
				: ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
					? node.arguments[0]
					: undefined;
		if (specifier !== undefined && ts.isStringLiteralLike(specifier))
			specifiers.push({
				specifier,
				kind: ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? 'static' : 'dynamic',
			});
		ts.forEachChild(node, visit);
	}
	visit(file);
	return specifiers;
}

const islandDirectory = new URL('islands/', generatedDirectory);
const islandDirectoryPath = fileURLToPath(islandDirectory);
const islandFiles = (await readdir(islandDirectory, { recursive: true, withFileTypes: true }))
	.filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
	.map((entry) =>
		posix.join(relative(islandDirectoryPath, entry.parentPath).split(sep).join('/'), entry.name),
	)
	.sort();
const islandSources = new Map(
	await Promise.all(
		islandFiles.map(async (fileName): Promise<readonly [string, string]> => [
			fileName,
			// The browser bundle precedes this manifest. Resolve the URL before hashing importers.
			(await readFile(new URL(fileName, islandDirectory), 'utf8')).replaceAll(
				'__SB_TOPOLOGY_STYLESHEET__',
				topologyStylesheetPath,
			),
		]),
	),
);
const scriptsByFile = new Map<string, EmbeddedScript>();
const visiting = new Set<string>();

/** Fingerprint each importer only once its dependency URLs refer to their final bytes. */
function embedScript(fileName: string): EmbeddedScript {
	const embedded = scriptsByFile.get(fileName);
	if (embedded !== undefined) return embedded;
	const source = islandSources.get(fileName);
	if (source === undefined) throw new Error(`Missing bundled island script: ${fileName}`);
	if (visiting.has(fileName)) throw new Error(`Cyclic island chunk dependency: ${fileName}`);
	visiting.add(fileName);

	const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.ESNext);
	let rewritten = source;
	const staticDependencies: string[] = [];
	const dynamicDependencies: string[] = [];
	for (const { specifier, kind } of moduleSpecifiers(file).toReversed()) {
		if (!specifier.text.startsWith('./') && !specifier.text.startsWith('../')) continue;
		const dependency = embedScript(posix.join(posix.dirname(fileName), specifier.text));
		(kind === 'static' ? staticDependencies : dynamicDependencies).push(dependency.path);
		rewritten = `${rewritten.slice(0, specifier.getStart(file))}${JSON.stringify(dependency.path)}${rewritten.slice(specifier.end)}`;
	}

	// A split chunk already has a bundler hash. Keep only the hash of the final, rewritten bytes.
	const stem = posix.basename(fileName, '.js').replace(/(?:-[\w-]{8})+$/u, '');
	const script = {
		path: `/assets/${stem}-${fingerprintOf(rewritten)}.js`,
		source: rewritten,
		staticDependencies,
		dynamicDependencies,
	};
	scriptsByFile.set(fileName, script);
	visiting.delete(fileName);
	return script;
}

const signInPageJsAssets = islandFiles.map((fileName): readonly [string, string] => {
	const script = embedScript(fileName);
	return [script.path, script.source];
});
const signInRouteEntryPaths = Object.fromEntries(
	signInRouteBundleKeys.map((key) => [key, embedScript(`${key}-island.js`).path]),
);
const scriptsByPath = new Map([...scriptsByFile.values()].map((script) => [script.path, script]));
function staticClosure(entryPaths: readonly string[]): readonly string[] {
	const visited = new Set<string>();
	const pending = [...entryPaths];
	for (let index = 0; index < pending.length; index += 1) {
		const path = pending[index];
		if (path === undefined || visited.has(path)) continue;
		const script = scriptsByPath.get(path);
		if (script === undefined) throw new Error(`Missing embedded script: ${path}`);
		visited.add(path);
		pending.push(...script.staticDependencies);
	}
	return [...visited];
}
function routeChunkPath(stem: string): string {
	const matches = islandFiles.filter((file) => file.startsWith(`${stem}-`) && file.endsWith('.js'));
	const match = matches[0];
	if (matches.length !== 1 || match === undefined)
		throw new Error(`Expected one ${stem} chunk, found ${matches.length}`);
	return embedScript(match).path;
}
const signedInAppEntryPath = embedScript('signed-in-app-island.js').path;
const organizationAdminChunkPath = routeChunkPath('organization-admin-island');
const signInRouteModulePreloads = Object.fromEntries(
	signInRouteBundleKeys.map((key) => [key, staticClosure([embedScript(`${key}-island.js`).path])]),
);
const signedInPageModulePreloads = Object.fromEntries(
	['approvals', 'me', 'machines', 'people', 'organization-admin'].map((route) => [
		`/${route}`,
		staticClosure([
			signedInAppEntryPath,
			routeChunkPath(`${route}-island`),
			...(route === 'organization-admin' ? [routeChunkPath('workspace-boards-tab')] : []),
		]),
	]),
);
const standaloneOrganizationAdminModulePreloads = staticClosure([
	signedInAppEntryPath,
	organizationAdminChunkPath,
]);
const signInPagesIslandPath = embedScript('sign-in-pages-island.js').path;
const signInPagesIslandIndex = signInPageJsAssets.findIndex(
	([path]) => path === signInPagesIslandPath,
);

// The packaged SPA imports the URL without importing the server's entire asset table.
await writeFile(
	new URL('sign-in-topology-path.ts', generatedDirectory),
	`export const signInTopologyStylesheetPath = ${JSON.stringify(topologyStylesheetPath)};\n`,
);

// Bundle the build artifacts as text/base64: neither host reads files at runtime to serve them.
await writeFile(
	new URL('sign-in-page-assets.js', generatedDirectory),
	[
		`export const signInTopologyStylesheet = ${JSON.stringify(topologyStylesheet)};`,
		`export const signInTopologyStylesheetPath = ${JSON.stringify(topologyStylesheetPath)};`,
		`export const signInStylesheet = ${JSON.stringify(stylesheet)};`,
		`export const signInStylesheetPath = "/assets/sign-in-${fingerprintOf(stylesheet)}.css";`,
		`export const signInPageJsAssets = ${JSON.stringify(signInPageJsAssets)};`,
		`export const signInRouteEntryPaths = ${JSON.stringify(signInRouteEntryPaths)};`,
		`export const signInRouteModulePreloads = ${JSON.stringify(signInRouteModulePreloads)};`,
		`export const signedInPageModulePreloads = ${JSON.stringify(signedInPageModulePreloads)};`,
		`export const standaloneOrganizationAdminModulePreloads = ${JSON.stringify(standaloneOrganizationAdminModulePreloads)};`,
		`export const signInPagesIsland = signInPageJsAssets[${String(signInPagesIslandIndex)}][1];`,
		`export const signInPagesIslandPath = ${JSON.stringify(signInPagesIslandPath)};`,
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
		"import type { SignInRouteBundleKey } from '../src/contracts/sign-in-route-bundles.ts';",
		"import type { SignedInNavigationState } from '../src/contracts/sign-in-navigation.ts';",
		'export declare const signInTopologyStylesheet: string;',
		'export declare const signInTopologyStylesheetPath: string;',
		'export declare const signInStylesheet: string;',
		'export declare const signInStylesheetPath: string;',
		'export declare const signInPageJsAssets: ReadonlyArray<readonly [string, string]>;',
		'export declare const signInRouteEntryPaths: Readonly<Record<SignInRouteBundleKey, string>>;',
		'export declare const signInRouteModulePreloads: Readonly<Record<SignInRouteBundleKey, readonly string[]>>;',
		"export declare const signedInPageModulePreloads: Readonly<Record<Exclude<SignedInNavigationState['page'], '/device'>, readonly string[]>>;",
		'export declare const standaloneOrganizationAdminModulePreloads: readonly string[];',
		'export declare const signInPagesIsland: string;',
		'export declare const signInPagesIslandPath: string;',
		'export declare const interFontBase64: string;',
		'export declare const interFontPath: string;',
		'export declare const jetbrainsMonoFontBase64: string;',
		'export declare const jetbrainsMonoFontPath: string;',
		'',
	].join('\n'),
);
