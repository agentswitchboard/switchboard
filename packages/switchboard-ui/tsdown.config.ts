import { readdirSync } from 'node:fs';

import { defineConfig } from 'tsdown';

const uiEntries = Object.fromEntries(
	readdirSync(new URL('./src/ui/', import.meta.url))
		.filter((fileName) => fileName.endsWith('.tsx'))
		.map((fileName) => {
			const primitiveName = fileName.slice(0, -'.tsx'.length);
			return [`ui/${primitiveName}`, `src/ui/${fileName}`];
		}),
);

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		admin: 'src/admin/index.ts',
		approvals: 'src/approvals/approval-cards.tsx',
		catalog: 'src/catalog/switchboard-catalog.ts',
		ceremony: 'src/ceremony/index.ts',
		composer: 'src/composer/index.ts',
		machines: 'src/machines/machine-list-schema.ts',
		registry: 'src/registry/switchboard-registry.tsx',
		shell: 'src/shell/switchboard-shell.tsx',
		topology: 'src/topology/switchboard-graph-canvas.tsx',
		...uiEntries,
	},
	format: 'esm',
	dts: true,
	clean: true,
	tsconfig: 'tsconfig.build.json',
	outDir: 'dist',
	outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
});
