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
	format: 'esm',
	splitting: true,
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
