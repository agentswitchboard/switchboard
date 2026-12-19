import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		'agent-surface-placement': 'src/agent-surface/agent-surface-placement.ts',
		composer: 'src/composer/index.ts',
		'detail-drawer': 'src/composer/detail-drawer-host.tsx',
		// Its own entry, free of React: the catalog and the composer proxy load declarations only.
		'card-declarations': 'src/agent-surface/declarations/index.ts',
	},
	format: 'esm',
	dts: true,
	clean: true,
	tsconfig: 'tsconfig.build.json',
	outDir: 'dist',
	outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
});
