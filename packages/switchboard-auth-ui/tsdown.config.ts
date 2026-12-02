import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		admin: 'src/admin/index.ts',
		approvals: 'src/approvals/index.ts',
		catalog: 'src/catalog/switchboard-catalog.ts',
		ceremony: 'src/ceremony/index.ts',
		composer: 'src/composer/index.ts',
		icons: 'src/icons/index.ts',
		machines: 'src/machines/machine-list-schema.ts',
		registry: 'src/registry/switchboard-registry.tsx',
	},
	format: 'esm',
	dts: true,
	clean: true,
	tsconfig: 'tsconfig.build.json',
	outDir: 'dist',
	outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
});
