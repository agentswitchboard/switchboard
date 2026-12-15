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
	],
	format: 'esm',
	outputOptions: { codeSplitting: true },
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
