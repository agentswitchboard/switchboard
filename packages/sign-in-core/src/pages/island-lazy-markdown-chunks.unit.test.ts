import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	signInTopologyStylesheetPath,
	signInStylesheet,
	signInPageJsAssets,
	interFontBase64,
	interFontPath,
	jetbrainsMonoFontBase64,
	jetbrainsMonoFontPath,
	signInStylesheetPath,
	signInTopologyStylesheet,
	signInPagesIslandPath,
	signInRouteEntryPaths,
	signedInPageModulePreloads,
	signInRouteModulePreloads,
} from '#sign-in-page-assets';

import { pageAssetResponse } from './page-document';

// Follow the embedded import graph, including assets reached by prefetch and lazy rendering.

const sourcesByPath = new Map(signInPageJsAssets);

const detailDrawerMarker = 'data-agent-detail-drawer';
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
		'keeps the composer and TipTap reachable on demand outside the %s static closure',
		(entry) => {
			// Arrange
			const entryPath = signInRouteEntryPaths[entry];

			// Act
			const firstLoad = closure(entryPath, 'static');
			const onDemand = closure(entryPath, 'static-and-dynamic');

			// Assert
			expect(assetsContaining(firstLoad, detailDrawerMarker)).toEqual([]);
			expect(assetsContaining(onDemand, detailDrawerMarker)).toHaveLength(1);
			expect(assetsContaining(firstLoad, composerMarker)).toEqual([]);
			expect(assetsContaining(firstLoad, tiptapMarker)).toEqual([]);
			const composerAssets = assetsContaining(onDemand, composerMarker);
			expect(composerAssets.length).toBeGreaterThan(0);
			for (const asset of composerAssets) {
				expect(assetsContaining(closure(asset, 'static'), 'markdown-table-scroll')).toEqual([]);
				expect(assetsContaining(closure(asset, 'static'), tiptapMarker)).toEqual([]);
			}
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

it.each(['sign-in-host-cloudflare', 'app-host-cloudflare'])(
	'publishes all embedded assets byte-for-byte in %s',
	(host) => {
		const root = `packages/${host}/dist/public`;
		expect(readFileSync(root + '/_headers', 'utf8')).toBe(
			'/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Content-Type-Options: nosniff\n',
		);
		const assets = new Map<string, string | Uint8Array>([
			...signInPageJsAssets,
			[signInStylesheetPath, signInStylesheet],
			[signInTopologyStylesheetPath, signInTopologyStylesheet],
			[interFontPath, Buffer.from(interFontBase64, 'base64')],
			[jetbrainsMonoFontPath, Buffer.from(jetbrainsMonoFontBase64, 'base64')],
		]);
		for (const [path, source] of assets)
			expect(readFileSync(root + path).equals(Buffer.from(source)), path).toBe(true);
	},
);

const signedInEntry = signInRouteEntryPaths['signed-in-app'];
const reachable = closure(signedInEntry, 'static-and-dynamic');

function signedInFirstLoad(route: string): ReadonlySet<string> {
	const firstLoad = new Set(closure(signedInEntry, 'static'));
	const prefixes = [route + '-island-'];
	if (route === 'organization-admin') prefixes.push('workspace-boards-tab-');
	for (const prefix of prefixes) {
		const paths = [...reachable].filter((path) => path.startsWith('/assets/' + prefix));
		expect(paths).toHaveLength(1);
		for (const path of paths)
			for (const dependency of closure(path, 'static')) firstLoad.add(dependency);
	}
	return firstLoad;
}

it('serves the self-contained topology styles only through a fingerprinted map asset', async () => {
	const response = pageAssetResponse(
		new Request('https://app.invalid' + signInTopologyStylesheetPath),
	);
	expect(response?.status).toBe(200);
	expect(response?.headers.get('content-type')).toBe('text/css; charset=utf-8');
	expect(response?.headers.get('cache-control')).toContain('immutable');
	const css = (await response?.text()) ?? '';
	expect(css).toContain('.react-flow__pane');
	expect(css).toContain('clamp(20rem,48dvh,28rem)');
	expect(css).not.toContain('@import');
	expect(signInStylesheet).not.toContain('.react-flow__pane');
	expect(signInTopologyStylesheetPath).toBe(
		'/assets/topology-' + createHash('sha256').update(css).digest('hex').slice(0, 16) + '.css',
	);
});
it.each(['me', 'people', 'approvals', 'organization-admin', 'machines'] as const)(
	'keeps the embedded JavaScript for /%s inside its cold-load budget',
	(route) => {
		const paths = signedInFirstLoad(route);
		expect(new Set(signedInPageModulePreloads[`/${route}`])).toEqual(paths);
		for (const marker of [
			detailDrawerMarker,
			composerMarker,
			tiptapMarker,
			'markdown-table-scroll',
			'react-flow__pane',
			'data-sb-topology-canvas',
			signInTopologyStylesheetPath,
		]) {
			expect(assetsContaining(paths, marker)).toEqual([]);
			expect(assetsContaining(reachable, marker).length).toBeGreaterThan(0);
		}
		const encoder = new TextEncoder();
		const bytes = [...paths].reduce((total, path): number => {
			const source = sourcesByPath.get(path);
			if (source === undefined) throw new Error('Missing embedded asset ' + path);
			return total + encoder.encode(source).byteLength;
		}, 0);
		expect(
			[...paths].filter((path) =>
				/^\/assets\/(?:dropdown-menu|drawer|provider-question-card|session-join-approval-card)-/u.test(
					path,
				),
			),
		).toEqual([]);
		expect(bytes).toBeLessThanOrEqual(810_000);
		expect(paths.size).toBeLessThanOrEqual(18);
		if (route === 'approvals') {
			for (const marker of [
				'workspaceManager',
				'ticketSigningKeyStaged',
				'managerApproved',
				'directEnrollment',
				'threadArchived',
				'stagedKeyAlreadyExists',
				'machineAllowanceChanged',
			]) {
				expect(assetsContaining(paths, marker), marker).toEqual([]);
				expect(assetsContaining(reachable, marker).length, marker).toBeGreaterThan(0);
			}
		}
	},
);

it.each([
	['ceremony', 620_000],
	['device', 825_000],
] as const)('keeps %s static preloads exact and inside its decoded budget', (entry, ceiling) => {
	const paths = closure(signInRouteEntryPaths[entry], 'static');
	expect(new Set(signInRouteModulePreloads[entry])).toEqual(paths);
	expect(
		[...paths].reduce(
			(total, path) => total + new TextEncoder().encode(sourcesByPath.get(path)).byteLength,
			0,
		),
	).toBeLessThanOrEqual(ceiling);
});

it('loads the timed pass codec on demand without a static import from the composer or any route', () => {
	const codecs = assetsContaining(reachable, 'armedRunCount');
	expect(codecs).toHaveLength(1);
	for (const route of ['approvals', 'organization-admin']) {
		expect(assetsContaining(signedInFirstLoad(route), 'armedRunCount')).toEqual([]);
	}
	const importers = signInPageJsAssets
		.filter(([, source]) => staticImports(source).some((path) => codecs.includes(path)))
		.map(([path]) => path);
	expect(importers).toEqual([]);
});

it('defers the Manage panel past the first Boards & Inbox render', () => {
	const firstLoad = signedInFirstLoad('organization-admin');
	for (const marker of ['data-workspace-row', 'Loading workspaces']) {
		expect(assetsContaining(reachable, marker).length).toBeGreaterThan(0);
		expect(assetsContaining(firstLoad, marker)).toEqual([]);
	}
});

// A fresh thread gives each entry a clean module cache and Zod configuration.
// Node links the exact embedded modules in ESM order. A caught CSP probe still counts.
const entryProbe = new URL(
	'data:text/javascript,' +
		encodeURIComponent(`
	import { registerHooks } from 'node:module';
	import { parentPort, workerData } from 'node:worker_threads';
	const { entry, assets } = workerData;
	registerHooks({
		resolve(specifier) {
			if (!assets.has(specifier)) throw new Error('Unexpected island import: ' + specifier);
			return { url: 'file://' + specifier, shortCircuit: true };
		},
		load(url) {
			return { format: 'module', source: assets.get(new URL(url).pathname), shortCircuit: true };
		},
	});

	let functionCalls = 0;
	let earlyReads = 0;
	let reads = 0;
	let config;
	Object.defineProperty(globalThis, '__zod_globalConfig', {
		get() { return config; },
		set(value) {
			config = new Proxy(value, {
				get(target, key) {
					if (key === 'jitless') {
						reads++;
						if (target.jitless !== true) earlyReads++;
					}
					return Reflect.get(target, key);
				},
			});
		},
	});
	function blocked() {
		functionCalls++;
		throw new EvalError('Dynamic code generation is disabled');
	}
	globalThis.Function = new Proxy(Function, { apply: blocked, construct: blocked });
	const island = await import(entry);
	if (typeof island.mountSignInIslands !== 'function' || reads === 0) {
		throw new Error('Entry did not initialize its island and schemas');
	}
	parentPort.postMessage({ earlyReads, functionCalls, jitless: config.jitless });
`),
);

it.each([...Object.values(signInRouteEntryPaths), signInPagesIslandPath])(
	'initializes Zod without an eval probe in the embedded graph of %s',
	async (entry) => {
		const worker = new Worker(entryProbe, {
			execArgv: [],
			workerData: { entry, assets: sourcesByPath },
		});
		try {
			const [observation]: unknown[] = await once(worker, 'message');
			expect(observation).toEqual({ earlyReads: 0, functionCalls: 0, jitless: true });
		} finally {
			await worker.terminate();
		}
	},
);

it('keeps the refusal view eager and the compose sender on demand', () => {
	const initial = closure(signedInEntry, 'static');
	expect(assetsContaining(initial, 'This page is unavailable')).toHaveLength(1);
	for (const marker of ['You can’t nudge agents in this workspace.']) {
		expect(assetsContaining(reachable, marker).length).toBeGreaterThan(0);
		expect(assetsContaining(initial, marker)).toEqual([]);
	}
});

it('leaves Zod’s JSON Schema generator out of every embedded script', () => {
	// The server still has it: only the island bundle replaces it (`tsdown.island.config.ts`).
	const schemaDialect = 'https://json-schema.org/draft/2020-12/schema';
	expect(JSON.stringify(z.toJSONSchema(z.string()))).toContain(schemaDialect);
	for (const [path, source] of signInPageJsAssets) {
		expect(source.includes(schemaDialect), path).toBe(false);
		// A module that still made a schema when it loads would fail there: this is what it asks for.
		expect(source.includes('draft-7'), path).toBe(false);
	}
});
