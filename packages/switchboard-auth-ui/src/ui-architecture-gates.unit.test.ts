import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const oxlintConfigSchema = z.object({
	jsPlugins: z.array(z.string()),
	settings: z.object({
		shadcn: z.object({
			ui: z.array(z.string()),
		}),
	}),
	overrides: z.array(
		z.object({
			files: z.array(z.string()),
			rules: z.record(z.string(), z.unknown()),
		}),
	),
});

function walkSourceFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (
				entry.name === 'node_modules' ||
				entry.name === 'dist' ||
				entry.name === '__generated__'
			) {
				continue;
			}
			results.push(...walkSourceFiles(fullPath));
		} else if (
			(entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
			!entry.name.includes('.test.') &&
			!entry.name.includes('-test-harness.')
		) {
			results.push(fullPath);
		}
	}
	return results;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '');
}

export function findUiTransportViolations(source: string): readonly string[] {
	const code = stripComments(source);
	return [...code.matchAll(/@tanstack\/(?:react-router|router-core)\b|\bfetch\b/gu)].map(
		(match) => match[0],
	);
}

it.each(['switchboard-ui', 'switchboard-auth-ui'])(
	'keeps %s free of routers and network calls',
	(name) => {
		const files = walkSourceFiles(join(repoRoot, 'packages', name, 'src'));
		expect(files.length).toBeGreaterThan(10);
		for (const file of files)
			expect(
				findUiTransportViolations(withoutToolKindLiteral(file, readFileSync(file, 'utf8'))),
				file,
			).toEqual([]);
	},
);

// Central names one kind of agent tool `fetch`. Only the two lines that spell that literal are
// allowed: any other use of the word, in these files too, is still a network call.
const toolKindLiteralLines: Readonly<Record<string, string>> = {
	'approval-schema.ts': "\t\t'fetch',",
	'tool-kind-presentation.ts': "\tfetch: { heading: 'Fetch', Icon: GlobeIcon },",
};
function withoutToolKindLiteral(file: string, source: string): string {
	const line = Object.entries(toolKindLiteralLines).find(([name]) =>
		file.endsWith(join('src', 'approvals', name)),
	)?.[1];
	return line === undefined
		? source
		: source
				.split('\n')
				.filter((candidate) => candidate !== line)
				.join('\n');
}

it('allows the tool kind literal in its two files and nothing else', () => {
	const schema = join('packages', 'switchboard-auth-ui', 'src', 'approvals', 'approval-schema.ts');
	const planted = "\t\t'fetch',\nconst reply = fetch('/');";
	expect(findUiTransportViolations(withoutToolKindLiteral(schema, planted))).toEqual(['fetch']);
	expect(findUiTransportViolations(withoutToolKindLiteral('other.ts', "\t\t'fetch',"))).toEqual([
		'fetch',
	]);
});

it.each([
	["import {Link} from '@tanstack/react-router';", '@tanstack/react-router'],
	["export * from '@tanstack/router-core';", '@tanstack/router-core'],
	["import('@tanstack/react-router')", '@tanstack/react-router'],
	['window.fetch("/")', 'fetch'],
	['globalThis.fetch', 'fetch'],
	['const f = fetch;', 'fetch'],
] as const)('flags a planted UI dependency in %s', (source, token) => {
	expect(findUiTransportViolations(source)).toEqual([token]);
	expect(findUiTransportViolations('/* ' + source + ' */')).toEqual([]);
});

export function findHardcodedRelativeHrefViolations(source: string): readonly string[] {
	const parsed = ts.createSourceFile('view.tsx', source, ts.ScriptTarget.Latest);
	const violations: string[] = [];
	function visit(node: ts.Node): void {
		if (
			ts.isJsxAttribute(node) &&
			ts.isIdentifier(node.name) &&
			(node.name.text === 'href' || node.name.text === 'action')
		) {
			const value = node.initializer;
			const literal = value && ts.isJsxExpression(value) ? value.expression : value;
			if (
				literal &&
				((ts.isStringLiteralLike(literal) && literal.text.startsWith('/')) ||
					(ts.isTemplateExpression(literal) && literal.head.text.startsWith('/')))
			) {
				violations.push(node.getText(parsed));
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return violations;
}

it.each([
	'<a href={`/people/${id}`}>',
	'<form action={`/device/${code}`}>',
	'<a href="/people">',
	"<a href='/people'>",
	"<a href={'/approvals'}>",
	'<a href={"/approvals"}>',
	'<form action="/device">',
	"<form action='/device'>",
	"<form action={'/device'}>",
	'<form action={"/device"}>',
	'<a href="/device?user_code=1">',
])('flags the hardcoded destination in %s', (source: string): void => {
	expect(findHardcodedRelativeHrefViolations(source)).toHaveLength(1);
	expect(findHardcodedRelativeHrefViolations(`/* ${source} */`)).toEqual([]);
});

it.each([
	"<a href={props.peopleHref ?? '/people'}>",
	'<a href="#section">',
	'<a href="https://example.com/people">',
	'<form action={deviceHref}>',
])('allows the host or page destination in %s', (source: string): void => {
	expect(findHardcodedRelativeHrefViolations(source)).toEqual([]);
});

it('leaves relative links and form destinations to the auth UI host', (): void => {
	const files = globSync('packages/switchboard-auth-ui/src/**/*.tsx', { cwd: repoRoot });
	expect(files.length).toBeGreaterThan(10);
	for (const file of files) {
		expect(
			findHardcodedRelativeHrefViolations(readFileSync(join(repoRoot, file), 'utf8')),
			file,
		).toEqual([]);
	}
});

const authUiDir = join(repoRoot, 'packages/switchboard-auth-ui');
const distDir = join(authUiDir, 'dist');

function authUiEntries(): ReadonlyMap<string, string> {
	const config = join(authUiDir, 'tsdown.config.ts');
	const parsed = ts.createSourceFile(config, readFileSync(config, 'utf8'), ts.ScriptTarget.Latest);
	const entries = new Map<string, string>();
	function visit(node: ts.Node): void {
		if (
			ts.isPropertyAssignment(node) &&
			node.name.getText(parsed) === 'entry' &&
			ts.isObjectLiteralExpression(node.initializer)
		) {
			for (const field of node.initializer.properties) {
				if (
					!ts.isPropertyAssignment(field) ||
					!(ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)) ||
					!ts.isStringLiteral(field.initializer)
				)
					throw new Error('Expected explicit auth UI entry paths');
				entries.set(field.name.text, join(authUiDir, field.initializer.text));
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return entries;
}

function moduleSpecifiers(file: string, source: string): readonly string[] {
	const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
	const imports: string[] = [];
	function visit(node: ts.Node): void {
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
			if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier))
				imports.push(node.moduleSpecifier.text);
		} else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
			const [argument] = node.arguments;
			if (argument && ts.isStringLiteralLike(argument)) imports.push(argument.text);
		} else if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument) &&
			ts.isStringLiteral(node.argument.literal)
		) {
			imports.push(node.argument.literal.text);
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return imports;
}

function localImportPaths(file: string, specifier: string): readonly string[] {
	const path = resolve(dirname(file), specifier);
	if (file.endsWith('.js')) return [path];
	// The declaration bundler writes .js specifiers even for declaration-only chunks.
	if (file.endsWith('.d.ts')) return [path.replace(/\.js$/u, '.d.ts')];
	const stem = path.replace(/\.js$/u, '');
	return [stem + '.ts', stem + '.tsx', join(stem, 'index.ts'), join(stem, 'index.tsx'), path];
}

export function findTopologyIsolationViolations(
	entries: readonly string[],
	overrides: ReadonlyMap<string, string> = new Map(),
): readonly string[] {
	const visited = new Set<string>();
	const violations: string[] = [];
	function walk(file: string): void {
		if (visited.has(file)) return;
		visited.add(file);
		const source = overrides.get(file) ?? readFileSync(file, 'utf8');
		for (const specifier of moduleSpecifiers(file, source)) {
			if (
				specifier.includes('machines-topology-map') ||
				specifier.includes('@xyflow/react') ||
				specifier.includes('@agent-collaboration/switchboard-ui/topology') ||
				specifier.endsWith('/machines-topology')
			) {
				violations.push(`${file} imports ${specifier}`);
				continue;
			}
			if (!specifier.startsWith('.')) continue;
			const next = localImportPaths(file, specifier).find(
				(candidate: string): boolean => overrides.has(candidate) || existsSync(candidate),
			);
			if (!next) throw new Error(`Unresolved import ${specifier} in ${file}`);
			walk(next);
		}
	}
	for (const entry of entries) walk(entry);
	return violations;
}

describe('isolated machine topology renderer', () => {
	const entries = authUiEntries();
	const nonTopologyEntries = Array.from(entries).filter(([name]) => name !== 'machines-topology');
	it('keeps the canvas behind the dedicated package export', (): void => {
		const manifest = z
			.object({
				exports: z.record(z.string(), z.unknown()),
				dependencies: z.record(z.string(), z.string()),
			})
			.parse(JSON.parse(readFileSync(join(authUiDir, 'package.json'), 'utf8')));
		expect(manifest.exports['./machines-topology']).toEqual({
			types: './dist/machines-topology.d.ts',
			import: './dist/machines-topology.js',
		});
		expect(Object.keys(manifest.dependencies)).not.toContain('@xyflow/react');
		expect(entries.get('machines-topology')).toBe(
			join(authUiDir, 'src/machines/machines-topology-map.tsx'),
		);
		expect(nonTopologyEntries.map(([name]) => name).toSorted()).toEqual([
			'admin',
			'approval-workbench',
			'approvals',
			'boards',
			'catalog',
			'ceremony',
			'composer',
			'icons',
			'index',
			'key-lifecycle',
			'machine-onboarding',
			'machines',
			'markdown-text',
			'registry',
		]);
		expect(findTopologyIsolationViolations(nonTopologyEntries.map(([, file]) => file))).toEqual([]);
	});
	it.skipIf(!existsSync(distDir))(
		'walks built runtime and declaration chunks independently',
		(): void => {
			for (const extension of ['.js', '.d.ts']) {
				const roots = nonTopologyEntries.map(([name]) => join(distDir, name + extension));
				expect(findTopologyIsolationViolations(roots)).toEqual([]);
			}
		},
	);
	it.each([
		['index.ts', "export { MachinesTopologyMap } from './machines-topology-map'"],
		['machines-panel.tsx', "import { MachinesTopologyMap } from './machines-topology-map'"],
		[
			'machines-panel.tsx',
			"import type { MachinesTopologyMapProps } from './machines-topology-map'",
		],
		['machine-row.tsx', "export type { Edge } from '@xyflow/react'"],
		['machine-list-model.ts', "import('@agent-collaboration/switchboard-ui/topology')"],
	])(
		'detects %s containing %s through the machines entry',
		(name: string, statement: string): void => {
			const root = join(authUiDir, 'src/machines/index.ts');
			const file = join(dirname(root), name);
			const planted = new Map([[file, statement]]);
			expect(findTopologyIsolationViolations([root], planted)).toEqual([
				expect.stringContaining(file + ' imports '),
			]);
		},
	);
	it.each(['.js', '.d.ts'])(
		'follows split %s chunks including dynamic and type imports',
		(extension: string): void => {
			const root = join(distDir, 'sample' + extension);
			const chunk = join(distDir, 'shared' + extension);
			const modules = new Map([
				[
					root,
					extension === '.js' ? "import('./shared.js')" : "export type { Item } from './shared.js'",
				],
				[chunk, "/* import '@xyflow/react' */"],
			]);
			expect(findTopologyIsolationViolations([root], modules)).toEqual([]);
			modules.set(
				chunk,
				extension === '.js' ? "import '@xyflow/react'" : "type Item = import('@xyflow/react').Edge",
			);
			expect(findTopologyIsolationViolations([root], modules)).toEqual([
				chunk + ' imports @xyflow/react',
			]);
		},
	);
});

const forgedMarkerPattern = /\bdata-sb-(?:frame|view)\b/u;

export function findForgedMarkersInSource(source: string): boolean {
	return forgedMarkerPattern.test(source);
}

const moduleSpecifierPattern =
	/(?:(?:import|export)\s+(?:[^'"]*?\s+from\s+)?|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/gu;

const FORBIDDEN_COMPOSER_PROXY_SPECIFIER_PATTERNS: readonly RegExp[] = [
	/(?:^|\/|-)jwks(?:\.|\/|$|-)/iu,
	/(?:^|\/|-)c8(?:\.|\/|$|-)/iu,
	/(?:^|\/)auth(?:\.[a-z0-9]+|\/|$)/iu,
	/(?:better-auth|drizzle-orm|sign-in-core|tool-access-ui|person-link)/iu,
];

export function findForbiddenComposerProxyImports(source: string): readonly string[] {
	const code = stripComments(source);
	const violations: string[] = [];
	for (const match of code.matchAll(moduleSpecifierPattern)) {
		const specifier = match[1];
		if (specifier === undefined) {
			continue;
		}
		if (FORBIDDEN_COMPOSER_PROXY_SPECIFIER_PATTERNS.some((pattern) => pattern.test(specifier))) {
			violations.push(specifier);
		}
	}
	return violations;
}

const FORBIDDEN_M2_APPROVALS_TOKENS = [
	'M2ApprovalsInboxView',
	'm2DecideCallRequest',
	'providerApproval',
	'providerQuestion',
	'unprovenCall',
	'ProviderApprovalCard',
	'ProviderQuestionCard',
	'UnprovenCallCard',
	'/api/approvals',
	'ENABLE_M2_APPROVALS',
] as const;

const FORBIDDEN_M2_FEATURE_FLAG_PATTERN =
	/\b(?:ENABLE_|FEATURE_|FLAG_)?M2_APPROVALS(?:_[A-Z0-9]+)?\b|\bm2Approvals(?:Enabled|Flag|Feature)\b/u;

export function findForbiddenM2ApprovalsTokens(source: string): readonly string[] {
	const hits: string[] = [];
	for (const token of FORBIDDEN_M2_APPROVALS_TOKENS) {
		if (source.includes(token)) {
			hits.push(token);
		}
	}
	const flagMatch = FORBIDDEN_M2_FEATURE_FLAG_PATTERN.exec(source);
	if (flagMatch !== null && !hits.includes(flagMatch[0])) {
		hits.push(flagMatch[0]);
	}
	return hits;
}

const REQUIRED_SHADCN_SCOPES = [
	'packages/switchboard-ui/src/**/*.{ts,tsx}',
	'packages/switchboard-genui/src/**/*.{ts,tsx}',
	'packages/switchboard-auth-ui/src/**/*.{ts,tsx}',
	'packages/oauth-approval-ui/src/**/*.{ts,tsx}',
	'packages/sign-in-core/src/pages/**/*.{ts,tsx}',
	'packages/switchboard-ui-demo/src/**/*.{ts,tsx}',
] as const;

/** A rule entry is `"error"` or `["error", options]`; anything else leaves the rule weaker. */
function ruleSeverityOf(entry: unknown): unknown {
	if (!Array.isArray(entry)) {
		return entry;
	}
	const items: readonly unknown[] = entry;
	return items[0];
}

describe('V2 5-package UI boundary, @shadcn/lint, marker-forgery, and V12 M2 prod gates', () => {
	it('enforces @shadcn/lint drift rules as errors on all 6 UI scopes in .oxlintrc.json', () => {
		const raw = readFileSync(join(repoRoot, '.oxlintrc.json'), 'utf8');
		const config = oxlintConfigSchema.parse(JSON.parse(raw));
		expect(config.jsPlugins).toContain('@shadcn/lint');
		// Without this, @shadcn/lint recognizes no design-system component outside switchboard-ui and
		// shadcn/no-restyle silently checks nothing in consumer packages.
		expect(config.settings.shadcn.ui).toContain('@agent-collaboration/switchboard-ui');
		const uiOverride = config.overrides.find((override) =>
			override.files.includes('packages/switchboard-ui/src/**/*.{ts,tsx}'),
		);
		expect(uiOverride).toBeDefined();
		for (const scope of REQUIRED_SHADCN_SCOPES) {
			expect(uiOverride?.files).toContain(scope);
		}
		for (const rule of [
			'shadcn/no-raw-colors',
			'shadcn/no-arbitrary-values',
			'shadcn/no-inline-styles',
			'shadcn/no-unknown-classes',
			'shadcn/require-static-classes',
			'shadcn/no-restyle',
		]) {
			expect(ruleSeverityOf(uiOverride?.rules[rule]), rule).toBe('error');
		}
	});

	const legacyToolAccessUiPackage = ['@agent-collaboration', 'tool-access-ui'].join('/');
	const legacyBetterAuthUiPackage = ['@better-auth-ui', 'react'].join('/');
	const legacyJsonRenderPackage = ['@json', 'render/'].join('-');

	it('enforces Layer 1 switchboard-ui directional boundary (zero domain, genui, auth, or legacy deps)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-ui/src'));
		expect(files.length).toBeGreaterThan(5);
		const forbidden = [
			'@agent-collaboration/switchboard-genui',
			'@agent-collaboration/switchboard-auth-ui',
			'@agent-collaboration/sign-in-core',
			legacyToolAccessUiPackage,
			'@agent-collaboration/oauth-approval-ui',
			legacyJsonRenderPackage,
			'@better-auth',
			'sonner',
			'input-otp',
		];
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces Layer 2 switchboard-genui directional boundary', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-genui/src'));
		expect(files.length).toBeGreaterThan(2);
		const forbidden = [
			'@agent-collaboration/switchboard-auth-ui',
			'@agent-collaboration/sign-in-core',
			legacyToolAccessUiPackage,
			legacyJsonRenderPackage,
			'@agent-collaboration/tool-host-',
			'@better-auth',
		];
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces Layer 3A switchboard-auth-ui pure presentational boundary (zero better-auth, tool-access-ui, sign-in-core, or browser network/storage globals)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-auth-ui/src'));
		expect(files.length).toBeGreaterThan(10);
		const forbidden = [
			legacyToolAccessUiPackage,
			legacyBetterAuthUiPackage,
			legacyJsonRenderPackage,
			'better-auth',
			'@agent-collaboration/sign-in-core',
			'fetch(',
			'XMLHttpRequest',
			'localStorage',
			'document.cookie',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces oauth-approval-ui Zero-SSR Switchboard boundary (zero hono/jsx, node:fs, tool-access-ui, or legacy copy)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/oauth-approval-ui/src'));
		expect(files.length).toBeGreaterThan(4);
		const forbiddenCode = [legacyToolAccessUiPackage, 'hono/jsx', 'react-dom/server', 'node:fs'];
		const forbiddenCopy = ['Hermes', 'household administrator'];
		for (const file of files) {
			const raw = readFileSync(file, 'utf8');
			const code = stripComments(raw);
			for (const token of forbiddenCode) {
				expect(code, `${file} must not import or use ${token}`).not.toContain(token);
			}
			for (const token of forbiddenCopy) {
				expect(raw, `${file} must not contain legacy copy ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces sign-in-core/src/pages Zero-SSR boundary and bans forged data-sb-frame / data-sb-view markers', () => {
		// Planted-forgery falsifier check: prove the scanner catches forged markers.
		expect(
			findForgedMarkersInSource(
				'<div data-sb-frame="ceremony-frame" data-sb-view="sign-in-card" />',
			),
		).toBe(true);
		expect(findForgedMarkersInSource('<SignInCardView />')).toBe(false);

		const files = walkSourceFiles(join(repoRoot, 'packages/sign-in-core/src/pages'));
		expect(files.length).toBeGreaterThan(10);
		const forbidden = [
			legacyToolAccessUiPackage,
			'@agent-collaboration/auth-ui',
			'react-dom/server',
			'sonner',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
			expect(
				findForgedMarkersInSource(contents),
				`${file} must not forge literal data-sb-frame or data-sb-view markers`,
			).toBe(false);
		}
	});

	it('keeps M2 approvals routes, components, and feature flags absent from sign-in-core per approvals/R14', () => {
		// Planted-violation falsifier checks: prove the gate fails on M2 routes, mounts, calls, or flags.
		expect(findForbiddenM2ApprovalsTokens("app.get('/api/approvals', handleApprovals);")).toContain(
			'/api/approvals',
		);
		expect(findForbiddenM2ApprovalsTokens('return <M2ApprovalsInboxView />;')).toContain(
			'M2ApprovalsInboxView',
		);
		expect(
			findForbiddenM2ApprovalsTokens('const parsed = m2DecideCallRequestSchema.parse(x);'),
		).toContain('m2DecideCallRequest');
		expect(findForbiddenM2ApprovalsTokens("const kind = 'providerApproval';")).toContain(
			'providerApproval',
		);
		expect(findForbiddenM2ApprovalsTokens("const kind = 'providerQuestion';")).toContain(
			'providerQuestion',
		);
		expect(findForbiddenM2ApprovalsTokens("const kind = 'unprovenCall';")).toContain(
			'unprovenCall',
		);
		expect(findForbiddenM2ApprovalsTokens('if (process.env.ENABLE_M2_APPROVALS) {}')).toContain(
			'ENABLE_M2_APPROVALS',
		);
		expect(findForbiddenM2ApprovalsTokens('if (config.FEATURE_M2_APPROVALS_PREVIEW) {}')).toContain(
			'FEATURE_M2_APPROVALS_PREVIEW',
		);
		expect(findForbiddenM2ApprovalsTokens('if (flags.m2ApprovalsEnabled) {}')).toContain(
			'm2ApprovalsEnabled',
		);
		expect(
			findForbiddenM2ApprovalsTokens(
				'return <ApprovalsHomeView organizationName="staging" canApproveMachines pendingLogins={[]} />;',
			),
		).toEqual([]);

		// Release 1 Live Browser /approvals explicitly owns the live Central person-link approval
		// schemas, call adapter, and /approvals island. Narrow allowances per file and token so wire
		// and call modules can never import UI components, no other sign-in-core module may leak
		// approval tokens, and no module may ever add an /api/approvals relay or M2 feature flag.
		const release1AllowedTokensByFile: Readonly<Record<string, ReadonlySet<string>>> = {
			'person-link/generated/central-person-link.gen.ts': new Set([
				'providerApproval',
				'providerQuestion',
			]),
			'person-link/person-approval-wire.ts': new Set([
				'providerApproval',
				'providerQuestion',
				'unprovenCall',
			]),
			'pages/islands/person-approvals-calls.ts': new Set([
				'providerApproval',
				'providerQuestion',
				'unprovenCall',
				'm2DecideCallRequest',
			]),
			'pages/islands/live-approvals-view.tsx': new Set([
				'M2ApprovalsInboxView',
				'm2DecideCallRequest',
			]),
		};
		const signInSrc = join(repoRoot, 'packages/sign-in-core/src');
		const files = walkSourceFiles(signInSrc);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			const relativePath = file.slice(signInSrc.length + 1).replaceAll('\\', '/');
			const allowed = release1AllowedTokensByFile[relativePath];
			const hits = findForbiddenM2ApprovalsTokens(contents);
			const disallowed = allowed === undefined ? hits : hits.filter((token) => !allowed.has(token));
			expect(
				disallowed,
				`${file} must not expose disallowed M2 approvals routes, components, or feature flags`,
			).toEqual([]);
		}
	});

	it('enforces V10 zero-auth isolation boundary on packages/composer-proxy/src', () => {
		// Planted-violation falsifier checks: prove the static import detector catches auth/c8/jwks leaks.
		expect(findForbiddenComposerProxyImports("import { mint } from './c8.js';")).toEqual([
			'./c8.js',
		]);
		expect(findForbiddenComposerProxyImports("import { verify } from './jwks.js';")).toEqual([
			'./jwks.js',
		]);
		expect(findForbiddenComposerProxyImports("import { getSession } from 'auth';")).toEqual([
			'auth',
		]);
		expect(findForbiddenComposerProxyImports("import { session } from './auth.js';")).toEqual([
			'./auth.js',
		]);
		expect(
			findForbiddenComposerProxyImports(
				"import { ComposerTaskRequestSchema } from '@agent-collaboration/switchboard-auth-ui/catalog';",
			),
		).toEqual([]);

		const proxySrc = join(repoRoot, 'packages/composer-proxy/src');
		const files = walkSourceFiles(proxySrc);
		expect(files.length).toBeGreaterThanOrEqual(3);
		const forbiddenProxyTokens = [
			'better-auth',
			'@better-auth',
			'drizzle-orm',
			'sign-in-core',
			'SignInJwks',
			legacyToolAccessUiPackage,
			legacyJsonRenderPackage,
			'tool-access-ui',
			'person-link',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			expect(
				findForbiddenComposerProxyImports(contents),
				`${file} must not import auth, jwks, or c8 modules in stateless composer-proxy`,
			).toEqual([]);
			for (const token of forbiddenProxyTokens) {
				expect(
					contents,
					`${file} must not import or reference ${token} in stateless composer-proxy`,
				).not.toContain(token);
			}
		}
	});
});

const pagesRoot = 'packages/sign-in-core/src/pages';
const uiRoots = ['packages/switchboard-ui/src', 'packages/switchboard-auth-ui/src'];
const ceremonies = [
	`${pagesRoot}/islands/sign-in-route.tsx`,
	`${pagesRoot}/islands/owner-ready-route.tsx`,
];
const remainingUiEffects = [
	'packages/switchboard-ui/src/agent-surface/agent-surface-frame.tsx',
	'packages/switchboard-ui/src/agent-surface/agent-surface-portal.tsx',
	'packages/switchboard-ui/src/markdown/tiptap-editor-inner.tsx',
	'packages/switchboard-auth-ui/src/approvals/approvals-workbench-panel.tsx',
	'packages/switchboard-auth-ui/src/approvals/use-approval-confirmation.ts',
	'packages/switchboard-auth-ui/src/approvals/use-decided-approval-grace.ts',
];
const effectNames = ['useEffect', 'useLayoutEffect', 'useInsertionEffect'];

function scanReactEffects(
	source: string,
	file = 'example.tsx',
): { readonly hits: string[]; readonly namedCalls: number } {
	let namedCalls = 0;
	const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const hits: string[] = [];
	function checkBindingName(name: string): void {
		if (effectNames.includes(name) || name === 'default') hits.push(name);
	}
	function visit(node: ts.Node): void {
		if (
			(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier) &&
			node.moduleSpecifier.text === 'react'
		) {
			const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
			if (clause?.name) hits.push('default');
			const bindings = ts.isExportDeclaration(node) ? node.exportClause : clause?.namedBindings;
			if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
				for (const specifier of bindings.elements)
					checkBindingName((specifier.propertyName ?? specifier.name).text);
			} else if (bindings || ts.isExportDeclaration(node)) hits.push('*');
		} else if (ts.isPropertyAccessExpression(node)) {
			if (effectNames.includes(node.name.text)) hits.push(node.name.text);
		} else if (
			ts.isElementAccessExpression(node) &&
			ts.isStringLiteralLike(node.argumentExpression)
		) {
			const name = node.argumentExpression.text;
			if (effectNames.includes(name)) hits.push(name);
		} else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
			const key = node.propertyName ?? node.name;
			const name = ts.isComputedPropertyName(key) ? key.expression : key;
			if (
				(ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
				effectNames.includes(name.text)
			)
				hits.push(name.text);
		} else if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			effectNames.includes(node.expression.text)
		) {
			namedCalls += 1;
			hits.push(node.expression.text);
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return { hits, namedCalls };
}

type Overrides = z.infer<typeof oxlintConfigSchema>['overrides'];
function effectOverrideOrder(overrides: Overrides): boolean {
	const shadcn = overrides.findIndex(({ rules }) => rules['shadcn/no-raw-colors'] === 'error');
	const ban = overrides.findIndex(
		({ rules }) => ruleSeverityOf(rules['no-restricted-imports']) === 'error',
	);
	const off = overrides.findIndex(({ rules }) => rules['no-restricted-imports'] === 'off');
	return shadcn >= 0 && ban > shadcn && off === ban + 1;
}

describe('V7 signed-in effect boundary', () => {
	it.each([
		...effectNames.flatMap((name) => [
			[`import { ${name} } from 'react'`, name],
			[`import { ${name} as fx } from 'react'`, name],
			[`React.${name}(() => {})`, name],
			[`R.${name}(() => {})`, name],
			[`const { ${name} } = React`, name],
			[`const { ${name}: fx } = React`, name],
			[`React["${name}"]()`, name],
			[`export { ${name} as fx } from 'react'`, name],
		]),
		["import * as React from 'react'", '*'],
		["import type * as R from 'react'", '*'],
		["import R from 'react'", 'default'],
		["import { default as React } from 'react'", 'default'],
		["export * from 'react'", '*'],
		["export { useEffect } from 'react'", 'useEffect'],
		['useEffect(() => {})', 'useEffect'],
	])('rejects %s', (source, expected) => {
		expect(scanReactEffects(source).hits).toEqual([expected]);
	});
	it('distinguishes a stale import from a remaining UI hook call', () => {
		expect(scanReactEffects("import { useEffect } from 'react'").namedCalls).toBe(0);
		expect(
			scanReactEffects("import { useEffect } from 'react'; useEffect(() => {})").namedCalls,
		).toBe(1);
	});
	it('allows named state, external stores, effect events, ref cleanup and inert text', () => {
		expect(
			scanReactEffects(`import {useState,useSyncExternalStore,useEffectEvent} from 'react';
// React.useEffect()
const text='useLayoutEffect'; /* import {useInsertionEffect} from 'react' */
const event=useEffectEvent(()=>{}); useState(0); useSyncExternalStore(subscribe, read);
const view=<div ref={node=>{node.focus();return ()=>node.blur()}} />;`).hits,
		).toEqual([]);
	});

	it('keeps signed-in and device pages clean and pins both directions of the UI exception list', () => {
		const actual: string[] = [];
		for (const root of [pagesRoot, ...uiRoots]) {
			const files = globSync(root + '/**/*.{ts,tsx}', { cwd: repoRoot });
			expect(files.length).toBeGreaterThan(10);
			for (const file of files) {
				if (
					ceremonies.includes(file) ||
					/\.test\.tsx?$/u.test(file) ||
					(root === pagesRoot && /-test-harness\.tsx?$/u.test(file))
				)
					continue;
				const { hits, namedCalls } = scanReactEffects(
					readFileSync(join(repoRoot, file), 'utf8'),
					file,
				);
				expect(
					hits.filter((name) => !effectNames.includes(name)),
					file,
				).toEqual([]);
				if (root === pagesRoot) expect(hits, file).toEqual([]);
				else if (hits.length > 0) {
					// A leftover import cannot keep a retired exception alive.
					expect(namedCalls, file).toBeGreaterThan(0);
					actual.push(file);
				}
			}
		}
		expect(remainingUiEffects).toHaveLength(6);
		expect(actual.toSorted()).toEqual(remainingUiEffects.toSorted());
	});
	const { overrides } = oxlintConfigSchema.parse(
		JSON.parse(readFileSync(join(repoRoot, '.oxlintrc.json'), 'utf8')),
	);
	it('orders the effect ban after shadcn and limits later exceptions to the exact approved paths', () => {
		expect(effectOverrideOrder(overrides)).toBe(true);
		const restricted = overrides.filter(
			({ rules }) => 'no-restricted-imports' in rules || 'no-restricted-properties' in rules,
		);
		expect(restricted).toHaveLength(2);
		const [ban, off] = restricted;
		expect(ban?.files).toEqual([pagesRoot, ...uiRoots].map((root) => root + '/**/*.{ts,tsx}'));
		expect(ban?.rules).toEqual({
			'no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: 'react',
							importNames: ['default', ...effectNames],
							message: expect.any(String),
						},
					],
				},
			],
			'no-restricted-properties': [
				'error',
				...effectNames.map((property) => ({ property, message: expect.any(String) })),
			],
		});
		expect(off?.rules).toEqual({
			'no-restricted-imports': 'off',
			'no-restricted-properties': 'off',
		});
		expect(off?.files).toEqual([
			...ceremonies,
			pagesRoot + '/**/*.test.{ts,tsx}',
			pagesRoot + '/**/*-test-harness.{ts,tsx}',
			...remainingUiEffects,
			...uiRoots.map((root) => root + '/**/*.test.{ts,tsx}'),
		]);
	});
	it('rejects a ban and exceptions planted before shadcn', () => {
		const index = overrides.findIndex(
			({ rules }) => ruleSeverityOf(rules['no-restricted-imports']) === 'error',
		);
		expect(index).toBeGreaterThan(0);
		expect(effectOverrideOrder([...overrides.slice(index), ...overrides.slice(0, index)])).toBe(
			false,
		);
	});
});
