import { createHash } from 'node:crypto';
import { mkdir, unlink, readdir, readFile, writeFile } from 'node:fs/promises';
import { posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'tsdown';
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

// Group the tree-shaken graph, not source barrels that also export deferred UI.
const parts = new URL('island-parts/', generatedDirectory);
const depth = new Map<string, number>();
const groups = new Map<string, string>();
const entries = ['sign-in-pages-island', ...signInRouteBundleKeys.map((key) => key + '-island')];
await build({
	config: false,
	inputOptions: { preserveEntrySignatures: 'allow-extension' },
	entry: Object.fromEntries(
		entries.map((name) => [name, fileURLToPath(new URL(name + '.js', parts))]),
	),
	platform: 'browser',
	format: 'esm',
	clean: true,
	dts: false,
	minify: true,
	outDir: '__generated__/islands',
	outExtensions: () => ({ js: '.js' }),
	outputOptions: {
		codeSplitting: {
			includeDependenciesRecursively: false,
			groups: [
				{
					name(id, graph): string | null {
						if (groups.has(id)) return groups.get(id) ?? null;
						const roots = new Set<string>();
						const visited = new Set([id]);
						for (const path of visited) {
							const info = graph.getModuleInfo(path);
							if (!info) continue;
							const route =
								/\/(approvals-island|machines-island|people-island|me-island|organization-admin-island|workspace-boards-tab)-[\w-]+\.js$/u.exec(
									path,
								)?.[1];
							if (path === id && route) return route;
							if (route || info.isEntry) {
								roots.add(route ?? posix.basename(path, '.js'));
								continue;
							}
							for (const importer of info.importers) visited.add(importer);
						}
						roots.delete('sign-in-pages-island');
						if (!roots.size || graph.getModuleInfo(id)?.isEntry) return null;
						if (roots.has('signed-in-app-island')) {
							for (const root of roots)
								if (!['signed-in-app-island', 'device-island', 'ceremony-island'].includes(root))
									roots.delete(root);
						}
						// Keep importers above lazy children. Merging across a lazy edge can create
						// cycles, making it impossible to fingerprint dependencies before importers.
						const level = (path: string): number => {
							const known = depth.get(path);
							if (known !== undefined) return known;
							const info = graph.getModuleInfo(path);
							if (!info) return 0;
							const value = Math.max(
								0,
								...info.importedIds.map(level),
								...info.dynamicallyImportedIds.map((dep) => level(dep) + 1),
							);
							depth.set(path, value);
							return value;
						};
						if (
							roots.has('signed-in-app-island') &&
							level(id) === 0 &&
							(!roots.has('device-island') || roots.has('ceremony-island'))
						) {
							roots.add('ceremony-island');
							roots.add('device-island');
						}
						if (roots.has('signed-in-app-island') && level(id) === 1) roots.add('device-island');
						if (
							roots.size >= 4 &&
							level(id) === 0 &&
							!roots.has('ceremony-island') &&
							!roots.has('device-island')
						) {
							roots.clear();
							roots.add('device-island');
							roots.add('signed-in-app-island');
						}
						// Tiny leaf helpers used on the same screens share a request with the
						// existing common controls. Keep route-specific and deferred code separate.
						if (level(id) === 0) {
							if (roots.has('me-island') && roots.has('people-island') && roots.size === 2)
								roots.add('ceremony-island');
							if (roots.has('approvals-island') && roots.has('ceremony-island')) {
								roots.clear();
								roots.add('ceremony-island');
								roots.add('device-island');
								roots.add('signed-in-app-island');
							} else if (
								roots.has('approvals-island') &&
								roots.has('workspace-boards-tab') &&
								!roots.has('me-island') &&
								!roots.has('people-island') &&
								!roots.has('signed-in-app-island')
							) {
								// Tiny leaf helpers shared by Approvals and Boards (short IDs, UUID check)
								// ride with shared-ap-de-l0 instead of spawning 85–224 B requests.
								roots.clear();
								roots.add('approvals-island');
								roots.add('device-island');
							}
						}
						// The queue and the shell badge both request the list reader and its leaf codecs.
						if (roots.size === 1 && roots.has('approvals-island') && level(id) <= 1)
							return 'approval-reads';
						const names = [...roots].toSorted();
						const group =
							'shared-' +
							names
								.map((name) => (name === 'signed-in-app-island' ? 'shell' : name.slice(0, 2)))
								.join('-') +
							'-l' +
							(level(id) === 2 && roots.has('signed-in-app-island') ? 3 : level(id));

						groups.set(id, group);
						return group;
					},
				},
			],
		},
	},
	plugins: [
		{
			name: 'coalesced-notices',
			renderChunk(code: string): string {
				const notices = new Set<string>();
				return code.replace(/\/\*\*[\s\S]*?\*\//gu, (notice: string): string => {
					if (!notice.includes('@license lucide-react')) return notice;
					if (notices.has(notice)) return '';
					notices.add(notice);
					return notice;
				});
			},
		},
	],
});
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
const signInAssetsVersion = fingerprintOf(signInPageJsAssets.map(([path]) => path).join('\n'));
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
		`export const signInAssetsVersion = ${JSON.stringify(signInAssetsVersion)};`,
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

const publicRoot = new URL('public/', generatedDirectory);
await mkdir(new URL('assets/fonts/', publicRoot), { recursive: true });
const publicAssets = new Map<string, string | Uint8Array>([
	...signInPageJsAssets,
	[`/assets/sign-in-${fingerprintOf(stylesheet)}.css`, stylesheet],
	[topologyStylesheetPath, topologyStylesheet],
	[interFontPath, interFontBytes],
	[jetbrainsMonoFontPath, jetbrainsMonoFontBytes],
]);
for (const relativePath of await readdir(new URL('assets/', publicRoot), { recursive: true })) {
	if (
		/-[a-f0-9]{16}\.(?:js|css|woff2)$/u.test(relativePath) &&
		!publicAssets.has('/assets/' + relativePath)
	) {
		await unlink(new URL('assets/' + relativePath, publicRoot));
	}
}
await Promise.all(
	[...publicAssets].map(async ([path, bytes]) => writeFile(new URL('.' + path, publicRoot), bytes)),
);
await writeFile(
	new URL('_headers', publicRoot),
	'/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Content-Type-Options: nosniff\n',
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
		'export declare const signInAssetsVersion: string;',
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
