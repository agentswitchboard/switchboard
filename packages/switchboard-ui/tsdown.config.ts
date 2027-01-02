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
		tokens: 'src/tokens/semantic-tones.ts',
		ceremony: 'src/ceremony/index.ts',
		markdown: 'src/markdown/index.ts',
		composer: 'src/markdown/composer-entry.ts',
		// The draft store alone (zod only): a page can find a saved draft without loading Markdown.
		'compose-draft': 'src/markdown/compose-draft-store.ts',
		shell: 'src/shell/index.ts',
		topology: 'src/topology/switchboard-graph-canvas.tsx',
		'ui/status-badge': 'src/chips/status-badge.tsx',
		'ui/entity-chip': 'src/chips/entity-chip.tsx',
		...uiEntries,
	},
	format: 'esm',
	inputOptions: { preserveEntrySignatures: 'allow-extension' },
	outputOptions: {
		codeSplitting: {
			includeDependenciesRecursively: false,
			groups: [
				{
					name: 'switchboard-shell',
					test: /[/\\]src[/\\]shell[/\\](?:switchboard-shell|phone-agent-fab|phone-bottom-tab-bar|shell-navigation-parts|shell-navigation-items)\.tsx?$/u,
					minSize: 0,
				},
				{
					name: 'workbench-shell',
					test: /[/\\]src[/\\]shell[/\\](?:workbench-shell|workbench-pane-resize-handle)\.tsx?$/u,
					minSize: 0,
				},
				{
					name: 'workbench-layout-store',
					test: /[/\\]src[/\\]shell[/\\]workbench-layout-store\.ts$/u,
					minSize: 0,
				},
				{
					name: 'shortcut-hint',
					test: /[/\\]src[/\\]primitives[/\\]shortcut-hint\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'copyable-id',
					test: /[/\\]src[/\\]primitives[/\\]copyable-id\.tsx$/u,
					minSize: 0,
				},
			],
		},
	},
	dts: true,
	clean: true,
	tsconfig: 'tsconfig.build.json',
	outDir: 'dist',
	outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
});
