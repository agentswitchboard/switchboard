import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		admin: 'src/admin/index.ts',
		approvals: 'src/approvals/index.ts',
		'approval-workbench': 'src/approvals/workbench-entry.ts',
		// Its own entry: the Boards view renders Markdown, so pages load it only when it is shown.
		boards: 'src/admin/boards-inbox-panel.tsx',
		catalog: 'src/catalog/switchboard-catalog.ts',
		ceremony: 'src/ceremony/index.ts',
		composer: 'src/composer/index.ts',
		icons: 'src/icons/index.ts',
		'key-lifecycle': 'src/key-lifecycle/index.ts',
		'machine-onboarding': 'src/machines/onboard-harness-drawer.tsx',
		machines: 'src/machines/index.ts',
		'machines-topology': 'src/machines/machines-topology-map.tsx',
		'markdown-text': 'src/shared/lazy-markdown-text.tsx',
		registry: 'src/registry/switchboard-registry.tsx',
	},
	format: 'esm',
	inputOptions: { preserveEntrySignatures: 'allow-extension' },
	outputOptions: {
		codeSplitting: {
			includeDependenciesRecursively: false,
			groups: [
				{
					name: 'device-code-href',
					test: /[/\\]src[/\\]approvals[/\\]device-code-href\.ts$/u,
					minSize: 0,
				},
				{
					name: 'question-number',
					test: /[/\\]src[/\\]approvals[/\\]question-number\.ts$/u,
					minSize: 0,
				},
				{
					name: 'device-approval-cards',
					test: /[/\\]src[/\\]approvals[/\\]device-approval-cards\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'admin-people-panel',
					test: /[/\\]src[/\\]admin[/\\]people-panel\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'admin-security-panel',
					test: /[/\\]src[/\\]admin[/\\]security-panel\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'admin-workspaces-panel',
					test: /[/\\]src[/\\]admin[/\\](?:workspaces-panel|workspace-membership-cell|workspace-usage-credits-summary|workspace-overview-section|workspace-extensions-panel|workspace-harnesses-schema)\.tsx?$/u,
					minSize: 0,
				},
				{
					name: 'admin-workspace-members-sheet',
					test: /[/\\]src[/\\]admin[/\\]workspace-members-sheet\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'admin-workspace-join-requests',
					test: /[/\\]src[/\\]admin[/\\]workspace-join-requests-section\.tsx$/u,
					minSize: 0,
				},
				{
					name: 'admin-workspace-membership-schema',
					test: /[/\\]src[/\\]admin[/\\]workspace-membership-schema\.ts$/u,
					minSize: 0,
				},
				{
					name: 'admin-workspaces-machines-summary',
					test: /[/\\]src[/\\]admin[/\\]workspaces-machines-summary\.tsx$/u,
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
