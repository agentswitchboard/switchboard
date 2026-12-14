import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { signInPageJsAssets, signInRouteEntryPaths } from '#sign-in-page-assets';

/**
 * The floating composer and its TipTap editor load only once a compose draft exists. These read
 * the embedded browser bundle itself: what a route's entry imports statically is fetched on first
 * paint, while a dynamic `import()` is fetched only when the shell mounts the composer.
 */

const sourcesByPath = new Map(signInPageJsAssets);

/** Code only the floating composer carries (its `data-sb-compose-state` attribute). */
const composerMarker = 'data-sb-compose-state';
/** Code only the TipTap/ProseMirror editor carries (ProseMirror's own editor class name). */
const tiptapMarker = 'ProseMirror';

function staticImports(source: string): readonly string[] {
	return [...source.matchAll(/(?:\bfrom|\bimport)\s*"(\/assets\/[^"]+\.js)"/gu)].flatMap((match) =>
		match[1] === undefined ? [] : [match[1]],
	);
}

function dynamicImports(source: string): readonly string[] {
	return [...source.matchAll(/\bimport\(\s*"(\/assets\/[^"]+\.js)"\s*\)/gu)].flatMap((match) =>
		match[1] === undefined ? [] : [match[1]],
	);
}

/** Every asset reachable from `entry`, following dynamic imports too when asked. */
function closure(entry: string, follow: 'static' | 'static-and-dynamic'): ReadonlySet<string> {
	const seen = new Set<string>();
	const pending = [entry];
	while (pending.length > 0) {
		const path = pending.pop();
		if (path === undefined || seen.has(path)) continue;
		const source = sourcesByPath.get(path);
		if (source === undefined) throw new Error(`Missing embedded asset ${path}`);
		seen.add(path);
		pending.push(...staticImports(source));
		if (follow === 'static-and-dynamic') pending.push(...dynamicImports(source));
	}
	return seen;
}

function assetsContaining(paths: ReadonlySet<string>, marker: string): readonly string[] {
	return [...paths].filter((path) => sourcesByPath.get(path)?.includes(marker) === true);
}

describe('lazy Markdown composer chunks', () => {
	it('points every dynamic import at a served, fingerprinted asset', () => {
		// Arrange
		const dynamicSpecifiers = signInPageJsAssets.flatMap(([, source]) => [
			...source.matchAll(/\bimport\(\s*([`"'])([^`"']+)\1\s*\)/gu),
		]);

		// Act
		const unserved = dynamicSpecifiers
			.map((match) => match[2] ?? '')
			.filter((specifier) => !sourcesByPath.has(specifier));

		// Assert
		expect(dynamicSpecifiers.length).toBeGreaterThan(0);
		expect(unserved).toEqual([]);
	});

	it.each(['signed-in-app'] as const)(
		'keeps the composer and TipTap out of the %s entry’s first load but reachable on demand',
		(entry) => {
			// Arrange
			const entryPath = signInRouteEntryPaths[entry];

			// Act
			const firstLoad = closure(entryPath, 'static');
			const onDemand = closure(entryPath, 'static-and-dynamic');

			// Assert
			expect(assetsContaining(firstLoad, composerMarker)).toEqual([]);
			expect(assetsContaining(firstLoad, tiptapMarker)).toEqual([]);
			expect(assetsContaining(onDemand, composerMarker).length).toBeGreaterThan(0);
			expect(assetsContaining(onDemand, tiptapMarker).length).toBeGreaterThan(0);
		},
	);
});

const forbiddenRuntime =
	/@tanstack\/[\w-]*devtools|react-query-devtools|TanStackRouterDevtools|tanstack-router-devtools|ReactQueryDevtools|__TANSTACK_ROUTER_DEVTOOLS__|\beval\s*\(|\bnew\s+Function\b/u;
it.each([
	'@tanstack/react-router-devtools',
	'react-query-devtools',
	'TanStackRouterDevtools',
	'tanstack-router-devtools',
	'ReactQueryDevtools',
	'__TANSTACK_ROUTER_DEVTOOLS__',
	'eval (code)',
	'new Function("code")',
])('rejects planted runtime marker %s', (marker) => {
	expect(marker).toMatch(forbiddenRuntime);
});
it('excludes devtools dependencies and dynamic code execution from embedded scripts', () => {
	for (const file of ['packages/sign-in-core/package.json', 'pnpm-lock.yaml'])
		expect(readFileSync(file, 'utf8').match(forbiddenRuntime)?.[0], file).toBeUndefined();
	for (const [path, source] of signInPageJsAssets)
		expect(source.match(forbiddenRuntime)?.[0], path).toBeUndefined();
	for (const entry of ['device', 'ceremony'] as const) {
		expect(
			assetsContaining(
				closure(signInRouteEntryPaths[entry], 'static-and-dynamic'),
				'/api/fleet/signed-in-route-context',
			),
		).toEqual([]);
		expect(
			closure(signInRouteEntryPaths[entry], 'static-and-dynamic').has(
				signInRouteEntryPaths['signed-in-app'],
			),
		).toBe(false);
	}
});

it('defers the Manage panel past the first Boards & Inbox render', () => {
	const entry = signInRouteEntryPaths['signed-in-app'];
	const reachable = closure(entry, 'static-and-dynamic');
	const firstLoad = new Set(closure(entry, 'static'));
	for (const prefix of ['organization-admin-island-', 'workspace-boards-tab-']) {
		const paths = [...reachable].filter((path) => path.startsWith('/assets/' + prefix));
		expect(paths).toHaveLength(1);
		for (const path of paths)
			for (const dependency of closure(path, 'static')) firstLoad.add(dependency);
	}
	for (const marker of ['data-workspace-row', 'Loading workspaces']) {
		expect(assetsContaining(reachable, marker).length).toBeGreaterThan(0);
		expect(assetsContaining(firstLoad, marker)).toEqual([]);
	}
});
