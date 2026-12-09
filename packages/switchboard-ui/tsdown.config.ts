import { readdirSync } from 'node:fs';

import { defineConfig } from 'tsdown';

const uiEntries = Object.fromEntries(
	readdirSync(new URL('./src/ui/', import.meta.url))
		.filter(
			(fileName) =>
				fileName.endsWith('.tsx') &&
				!fileName.endsWith('.test.tsx') &&
				!fileName.endsWith('.spec.tsx'),
		)
		.map((fileName) => {
			const primitiveName = fileName.slice(0, -'.tsx'.length);
			return [`ui/${primitiveName}`, `src/ui/${fileName}`];
		}),
);

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		ceremony: 'src/ceremony/index.ts',
		markdown: 'src/markdown/index.ts',
		// The draft store alone (zod only): a page can find a saved draft without loading Markdown.
		'compose-draft': 'src/markdown/compose-draft-store.ts',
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
