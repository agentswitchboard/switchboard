import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		admin: 'src/admin/index.ts',
		approvals: 'src/approvals/index.ts',
		// Its own entry: the Boards view renders Markdown, so pages load it only when it is shown.
		boards: 'src/admin/boards-inbox-panel.tsx',
		catalog: 'src/catalog/switchboard-catalog.ts',
		ceremony: 'src/ceremony/index.ts',
		composer: 'src/composer/index.ts',
		icons: 'src/icons/index.ts',
		'key-lifecycle': 'src/key-lifecycle/index.ts',
		machines: 'src/machines/index.ts',
		'machines-topology': 'src/machines/machines-topology-map.tsx',
		registry: 'src/registry/switchboard-registry.tsx',
	},
	format: 'esm',
	dts: true,
	clean: true,
	tsconfig: 'tsconfig.build.json',
	outDir: 'dist',
	outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
});
