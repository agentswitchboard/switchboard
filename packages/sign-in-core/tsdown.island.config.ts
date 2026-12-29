import { defineConfig } from 'tsdown';

import { signInRouteBundleKeys } from './src/contracts/sign-in-route-bundles.ts';

/** Browser entries and their shared chunks are embedded like the stylesheet. */
export default defineConfig({
	entry: {
		'sign-in-pages-island': 'src/pages/islands/sign-in-pages-island.tsx',
		...Object.fromEntries(
			signInRouteBundleKeys.map((key) => [`${key}-island`, `src/pages/islands/${key}-island.tsx`]),
		),
	},
	plugins: [
		// Each Lucide module repeats the same attribution. Preserve every distinct
		// notice once per delivered chunk, including separately served lazy chunks.
		{
			name: 'deduplicate-lucide-notices',
			renderChunk(code: string): string {
				const notices = new Set<string>();
				return code.replace(
					/^\/\*\*\n\* @license lucide-react [^\n]+\n(?:\*[^\n]*\n)*?\*\//gmu,
					(notice: string): string => {
						if (notices.has(notice)) return '';
						notices.add(notice);
						return notice;
					},
				);
			},
		},
		// The island graph is built before the manifest that embeds it. The package build
		// imports the generated path directly. Both use the same final stylesheet URL.
		{
			name: 'sign-in-island-asset-paths',
			resolveId(source: string): string | null {
				return source.endsWith('/__generated__/sign-in-topology-path')
					? '\0sign-in-topology-path'
					: null;
			},
			load(id: string): string | null {
				return id === '\0sign-in-topology-path'
					? 'export const signInTopologyStylesheetPath = "__SB_TOPOLOGY_STYLESHEET__";'
					: null;
			},
		},
		// Import order between shared chunks is not stable. Set the browser policy
		// in Zod itself, before any importer can construct an object schema.
		{
			name: 'sign-in-islands-jitless-zod',
			transform(code: string, id: string): string | null {
				const path = id.replaceAll('\\', '/');
				if (!/\/zod\/v4\/core\/core\.c?js$/u.test(path)) return null;
				const binding = 'globalConfig = globalThis.__zod_globalConfig;';
				if (!code.includes(binding) || !code.includes('function config('))
					throw new Error('Check the Zod core initializer before bundling sign-in islands');
				return code.replace(binding, binding + '\nconfig({ jitless: true });');
			},
		},
		// Every classic Zod schema refers to the JSON Schema generator, so no bundler can drop it. No
		// page describes a schema: the composer proxy does that on the server. Each export keeps its
		// name and refuses to run.
		{
			name: 'sign-in-islands-without-json-schema',
			transform(code: string, id: string): string | null {
				const path = id.replaceAll('\\', '/');
				if (!/\/zod\/v4\/core\/(?:json-schema-processors|to-json-schema)\.c?js$/u.test(path))
					return null;
				const names = [...code.matchAll(/^export (?:const|function) (\w+)/gmu)].map(
					(match) => match[1] ?? '',
				);
				if (names.length === 0 || names.length !== [...code.matchAll(/^export\b/gmu)].length)
					throw new Error('Check the Zod JSON Schema exports before bundling sign-in islands');
				return [
					"const refuse = () => { throw new Error('This page cannot describe a schema'); };",
					// Zod calls the method factories while it builds each schema.
					...names.map(
						(name) =>
							`export const ${name} = ${/^create\w+Method$/u.test(name) ? '() => refuse' : 'refuse'};`,
					),
				].join('\n');
			},
		},
	],
	format: 'esm',
	outputOptions: {
		codeSplitting: {
			groups: [
				{
					name: 'island-schemas',
					test: /node_modules\/zod\/v4\//u,
					priority: 21,
					minShareCount: 2,
				},
				{
					name: 'island-runtime',
					test: /src\/(?:contracts\/sign-in-platform|pages\/islands\/island-subscriptions|person-link\/zod-without-jit)\.ts$/u,
					priority: 18,
					minShareCount: 2,
				},
				{
					name: 'chunk-boundary',
					test: /packages\/switchboard-ui\/dist\/chunk-error-boundary-[^/]+\.js$/u,
					priority: 17,
				},
				// Approvals and the shell's badge always need all of these codecs, so they are one request.
				{
					name: 'approval-wires',
					test: /src\/person-link\/(?:person-approval|session-approvals|mcp-tool-approval|request-resolution)-wire\.ts$/u,
					priority: 15,
				},
				// What the queue and every lazy card say about a request.
				{
					name: 'approval-presentation',
					test: /packages\/switchboard-auth-ui\/dist\/(?:approval-status-presentation|portal-badge|question-answer|session-mode-label|tool-kind-presentation|visible-literal-text)-[^/]+\.js$/u,
					priority: 15,
					minShareCount: 2,
				},
				{
					name: 'person-link-transport',
					test: /src\/pages\/islands\/browser-person-link(?:-ports)?\.tsx?$/u,
					priority: 15,
					minShareCount: 2,
				},
				{
					// Ceremony and device also use step-up. Keep page controls and the
					// person link out of this shared group.
					name: 'signed-in-helpers',
					test: /(?:src\/pages\/islands\/(?:step-up-notices|browser-second-factor|passkey-step-up)\.tsx?|packages\/switchboard-auth-ui\/dist\/harness-labels-[^/]+\.js)$/u,
					minShareCount: 2,
					priority: 14,
				},
				{
					// Boards also formats IDs. Keep that helper out of the heavier approval presentation group.
					name: 'signed-in-page-helpers',
					test: /(?:src\/pages\/islands\/(?:agent-surface\/(?:agent-local-search|agent-surface-workbench-bridge|agent-working-glyph|agent-surface-slots|agent-surface-browser-storage)|compose-recipient-store|signed-in-route-search|approval-step-up-freshness|route-transition-skeleton)\.tsx?|packages\/switchboard-auth-ui\/dist\/format-short-id-[^/]+\.js)$/u,
					minShareCount: 2,
					priority: 16,
				},
				{
					name: 'query-observers',
					test: /node_modules\/@tanstack\/(?:query-core|react-query)\/build\/modern\/(?:queryObserver|infiniteQueryObserver|useBaseQuery|useQuery|useInfiniteQuery|QueryErrorResetBoundary|IsRestoringProvider|errorBoundaryUtils|suspense)\.js$/u,
					minShareCount: 2,
					priority: 13,
				},
				{
					name: 'lucide-icons',
					test: /node_modules\/.*lucide-react\/dist\/esm\/icons\/[^/]+\.mjs$/u,
					minShareCount: 2,
					priority: 20,
				},
				{
					name: 'switchboard-ui-ceremony',
					test: /packages\/switchboard-ui\/dist\/(?:ui\/(?:alert|alert-dialog|badge|button|card|input|spinner|tabs)|cn)\.js$/u,
					minShareCount: 2,
					priority: 19,
				},
				{
					name: 'switchboard-ui-signed-in',
					test: /packages\/switchboard-ui\/dist\/(?:ui\/(?:agent-surface-chrome|armed-action-button|confirm-action-button|destructive-confirm-dialog|skeleton|icon-tooltip|use-armed-trigger)|(?:agent-surface-chrome|phone-keyboard-viewport|workbench-tier)(?:-[^/]+)?)\.js$/u,
					minShareCount: 2,
					priority: 16,
				},
			],
		},
	},
	platform: 'browser',
	outDir: '__generated__/islands',
	outExtensions: () => ({ js: '.js' }),
	clean: true,
	dts: false,
	minify: true,
	tsconfig: 'tsconfig.build.json',
	deps: { alwaysBundle: [/.*/u], onlyBundle: false },
	define: { 'process.env.NODE_ENV': '"production"' },
});
