import { defineConfig } from 'tsdown';

export default defineConfig({
	clean: true,
	dts: true,
	entry: {
		index: 'src/index.ts',
		'cli/sign-in-host-node': 'src/cli/sign-in-host-node.ts',
		'cli/switchboard-pair': 'src/cli/switchboard-pair.ts',
	},
	format: 'esm',
	outExtensions: () => ({ dts: '.d.ts', js: '.js' }),
	outDir: 'dist',
	tsconfig: 'tsconfig.build.json',
});
