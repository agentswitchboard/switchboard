import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const packageRoot = resolve(import.meta.dirname, '../..');
const sourceRoot = join(packageRoot, 'src');
const distDir = join(packageRoot, 'dist');

const barrelPath = join(distDir, 'admin.js');
const groupPrefixes = [
	'admin-people-panel-',
	'admin-security-panel-',
	'admin-workspaces-panel-',
	'admin-workspace-members-sheet-',
	'admin-workspace-join-requests-',
	'admin-workspace-membership-schema-',
	'admin-workspaces-machines-summary-',
];

it('keeps the public admin entry and its side-effect policy', (): void => {
	const manifest = z
		.object({
			sideEffects: z.boolean(),
			exports: z.record(z.string(), z.unknown()),
		})
		.parse(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')));
	expect(manifest.sideEffects).toBe(false);
	expect(manifest.exports['./admin']).toEqual({
		types: './dist/admin.d.ts',
		import: './dist/admin.js',
	});
});

it.skipIf(!existsSync(distDir))(
	'preserves exactly the admin runtime and declaration exports',
	(): void => {
		const index = join(sourceRoot, 'admin/index.ts');
		const source = readFileSync(index, 'utf8');
		const declarations = join(distDir, 'admin.d.ts');
		expect(collectExportedNames(barrelPath, readFileSync(barrelPath, 'utf8'), 'values')).toEqual(
			collectExportedNames(index, source, 'values'),
		);
		expect(collectExportedNames(declarations, readFileSync(declarations, 'utf8'), 'all')).toEqual(
			collectExportedNames(index, source, 'all'),
		);
	},
);

it.skipIf(!existsSync(distDir))(
	'delegates to distinct admin chunks and isolates independent groups',
	(): void => {
		const imports = new Set(localImports(barrelPath, 'static', new Map()));
		const chunks = new Set<string>();
		for (const prefix of groupPrefixes) {
			const matches = [...imports].filter(
				(file: string): boolean => basename(file).startsWith(prefix) && file.endsWith('.js'),
			);
			expect(matches, prefix).toHaveLength(1);
			for (const file of matches) {
				expect(existsSync(file), file).toBe(true);
				chunks.add(file);
				if (prefix === 'admin-people-panel-' || prefix === 'admin-security-panel-') {
					expect(findBundledGroups(file), file).toEqual([file]);
				}
			}
		}
		expect(chunks.size).toBe(groupPrefixes.length);
	},
);

function isRelative(specifier: string): boolean {
	return specifier.startsWith('./') || specifier.startsWith('../');
}

function findBareRelativeSideEffectImports(
	sourceDir: string,
	overrides: ReadonlyMap<string, string> = new Map(),
): readonly string[] {
	const violations: string[] = [];
	const files = globSync('**/*.{ts,tsx}', {
		cwd: sourceDir,
		exclude: ['**/*.test.*', '**/*.spec.*', '**/*.d.ts', '**/*-test-harness.*'],
	});
	if (files.length === 0) throw new Error(`No source files found in ${sourceDir}`);
	for (const file of files) {
		const path = join(sourceDir, file);
		const source = overrides.get(path) ?? readFileSync(path, 'utf8');
		const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
		for (const statement of parsed.statements) {
			if (!ts.isImportDeclaration(statement)) continue;
			const { importClause, moduleSpecifier } = statement;
			if (!ts.isStringLiteral(moduleSpecifier) || !isRelative(moduleSpecifier.text)) continue;
			const bindings = importClause?.namedBindings;
			if (
				!importClause ||
				(!importClause.isTypeOnly &&
					!importClause.name &&
					bindings &&
					ts.isNamedImports(bindings) &&
					bindings.elements.length === 0)
			) {
				violations.push(`${file} imports ${moduleSpecifier.text}`);
			}
		}
	}
	return violations;
}

it('has no relative imports that rely on module evaluation alone', (): void => {
	expect(findBareRelativeSideEffectImports(sourceRoot)).toEqual([]);
});

it('flags bare and empty relative imports but permits type imports and external styles', (): void => {
	const source = `
		import './register-cards';
		import {} from '../register-cards';
		import type {} from './types';
		import '@agent-collaboration/switchboard-ui/styles.css';
		/* import './commented'; */
	`;
	const overrides = new Map([[join(sourceRoot, 'index.ts'), source]]);
	expect(findBareRelativeSideEffectImports(sourceRoot, overrides)).toEqual([
		'index.ts imports ./register-cards',
		'index.ts imports ../register-cards',
	]);
});

function extractLocalModuleSpecifiers(
	filePath: string,
	sourceText: string,
	mode: 'static' | 'all' = 'all',
): readonly string[] {
	const parsed = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
	const specifiers: string[] = [];
	function visit(node: ts.Node): void {
		let specifier: ts.Expression | undefined;
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
			specifier = node.moduleSpecifier;
		} else if (
			mode === 'all' &&
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword
		) {
			[specifier] = node.arguments;
		}
		if (specifier && ts.isStringLiteralLike(specifier) && isRelative(specifier.text)) {
			specifiers.push(specifier.text);
		}
		ts.forEachChild(node, visit);
	}
	visit(parsed);
	return specifiers;
}

function localImports(
	filePath: string,
	mode: 'static' | 'all',
	overrides: ReadonlyMap<string, string>,
): readonly string[] {
	const source = overrides.get(filePath) ?? readFileSync(filePath, 'utf8');
	return extractLocalModuleSpecifiers(filePath, source, mode).map((specifier: string): string =>
		resolve(dirname(filePath), specifier),
	);
}

function findStaticImportCycles(
	entryFiles: readonly string[],
	overrides: ReadonlyMap<string, string> = new Map(),
): readonly (readonly string[])[] {
	const visited = new Set<string>();
	const onStack = new Set<string>();
	const cycles: string[][] = [];
	function visit(path: string): void {
		if (onStack.has(path)) {
			const stack = [...onStack];
			cycles.push([...stack.slice(stack.indexOf(path)), path]);
			return;
		}
		if (visited.has(path)) return;
		visited.add(path);
		onStack.add(path);
		for (const dependency of localImports(path, 'static', overrides)) visit(dependency);
		onStack.delete(path);
	}
	for (const file of entryFiles) visit(file);
	return cycles;
}

function collectExportedNames(
	filePath: string,
	sourceText: string,
	mode: 'values' | 'all',
): readonly string[] {
	const parsed = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
	const names: string[] = [];
	for (const statement of parsed.statements) {
		if (ts.isExportDeclaration(statement)) {
			if (mode === 'values' && statement.isTypeOnly) continue;
			const clause = statement.exportClause;
			if (!clause || !ts.isNamedExports(clause))
				throw new Error(`Expected named exports in ${filePath}`);
			for (const element of clause.elements) {
				if (mode === 'all' || !element.isTypeOnly) names.push(element.name.text);
			}
		} else if (
			ts.isExportAssignment(statement) ||
			(ts.canHaveModifiers(statement) &&
				ts
					.getModifiers(statement)
					?.some((modifier: ts.Modifier): boolean => modifier.kind === ts.SyntaxKind.ExportKeyword))
		) {
			throw new Error(
				`Unexpected export outside the named facade in ${filePath}: ${statement.getText(parsed)}`,
			);
		}
	}
	return names.toSorted();
}

function findBundledGroups(
	entry: string,
	overrides: ReadonlyMap<string, string> = new Map(),
): readonly string[] {
	const reachable = new Set([entry]);
	for (const file of reachable) {
		for (const imported of localImports(file, 'all', overrides)) reachable.add(imported);
	}
	return [...reachable].filter((file: string): boolean =>
		groupPrefixes.some((prefix: string): boolean => basename(file).startsWith(prefix)),
	);
}

it.skipIf(!existsSync(distDir))('has no static cycles anywhere in the built package', (): void => {
	const files = globSync('**/*.js', { cwd: distDir }).map((file: string): string =>
		join(distDir, file),
	);
	expect(files.length).toBeGreaterThan(0);
	expect(findStaticImportCycles(files)).toEqual([]);
});

it('detects a static back edge but allows a dynamic return to the entry', (): void => {
	const first = join(distDir, 'a.js');
	const second = join(distDir, 'b.js');
	const overrides = new Map([
		[first, "export * from './b.js';"],
		[second, "import './a.js';"],
	]);
	expect(findStaticImportCycles([first, second], overrides)).toEqual([[first, second, first]]);
	overrides.set(second, "import('./a.js');");
	expect(findStaticImportCycles([first, second], overrides)).toEqual([]);
});

it('distinguishes comment markers in strings from commented imports', (): void => {
	const source = `const marker = '/*'; import './visible.js'; /* import './hidden.js'; */
		const url = '//'; import('../lazy.js'); // import './ignored.js';
		export { value } from './shared.js';`;
	expect(extractLocalModuleSpecifiers('entry.js', source)).toEqual([
		'./visible.js',
		'../lazy.js',
		'./shared.js',
	]);
});

it('compares public aliases and counts type-only names only for declarations', (): void => {
	const source =
		"export type { Props } from './types'; export { value as Panel, type Row } from './panel';";
	expect(collectExportedNames('index.ts', source, 'values')).toEqual(['Panel']);
	expect(collectExportedNames('index.ts', source, 'all')).toEqual(['Panel', 'Props', 'Row']);
});

it('detects a direct import of another group', (): void => {
	const entry = join(distDir, 'admin-people-panel-entry.js');
	const dependency = join(distDir, 'admin-workspaces-panel-other.js');
	const overrides = new Map([
		[entry, "import './admin-workspaces-panel-other.js';"],
		[dependency, ''],
	]);
	expect(findBundledGroups(entry, overrides)).toEqual([entry, dependency]);
});

it('detects a group reached through a shared module', (): void => {
	const entry = join(distDir, 'admin-security-panel-entry.js');
	const dependency = join(distDir, 'admin-workspace-membership-schema-other.js');
	const overrides = new Map([
		[entry, "export * from './shared.js';"],
		[join(distDir, 'shared.js'), "import('./admin-workspace-membership-schema-other.js');"],
		[dependency, ''],
	]);
	expect(findBundledGroups(entry, overrides)).toEqual([entry, dependency]);
});

function resolveExportedBindingSourceChunk(
	facadePath: string,
	exportName: string,
	overrides: ReadonlyMap<string, string> = new Map(),
): string | undefined {
	const source = overrides.get(facadePath) ?? readFileSync(facadePath, 'utf8');
	const parsed = ts.createSourceFile(facadePath, source, ts.ScriptTarget.Latest, true);
	const imports = new Map<string, string>();
	for (const statement of parsed.statements) {
		if (!ts.isImportDeclaration(statement)) continue;
		const bindings = statement.importClause?.namedBindings;
		const specifier = statement.moduleSpecifier;
		if (
			bindings &&
			ts.isNamedImports(bindings) &&
			ts.isStringLiteral(specifier) &&
			isRelative(specifier.text)
		) {
			for (const element of bindings.elements) {
				imports.set(element.name.text, resolve(dirname(facadePath), specifier.text));
			}
		}
	}
	for (const statement of parsed.statements) {
		if (!ts.isExportDeclaration(statement)) continue;
		const { exportClause, moduleSpecifier } = statement;
		if (!exportClause || !ts.isNamedExports(exportClause)) continue;
		for (const element of exportClause.elements) {
			if (element.name.text !== exportName) continue;
			if (!moduleSpecifier) return imports.get(element.propertyName?.text ?? element.name.text);
			if (ts.isStringLiteral(moduleSpecifier) && isRelative(moduleSpecifier.text)) {
				return resolve(dirname(facadePath), moduleSpecifier.text);
			}
		}
	}
	return undefined;
}

it.skipIf(!existsSync(distDir))(
	'keeps formatShortId outside the facade and all admin groups',
	(): void => {
		const chunkPath = resolveExportedBindingSourceChunk(barrelPath, 'formatShortId');
		if (!chunkPath || chunkPath === barrelPath)
			throw new Error('Expected formatShortId in a separate imported chunk');
		expect(findBundledGroups(chunkPath)).toEqual([]);
	},
);

it.skipIf(!existsSync(distDir))('keeps admin groups out of the catalog', (): void => {
	expect(findBundledGroups(join(distDir, 'catalog.js'))).toEqual([]);
});

it.each([
	"export { formatShortId } from './f.js';",
	"export { t as formatShortId } from './f.js';",
	"import { t as formatShortId } from './f.js'; export { formatShortId };",
	"import { t as local } from './f.js'; export { local as formatShortId };",
])('traces the helper to a planted panel import in %s', (source: string): void => {
	const helper = join(distDir, 'f.js');
	const panel = join(distDir, 'admin-people-panel-other.js');
	const overrides = new Map([
		[barrelPath, source],
		[helper, "import './admin-people-panel-other.js';"],
		[panel, ''],
	]);
	const chunkPath = resolveExportedBindingSourceChunk(barrelPath, 'formatShortId', overrides);
	expect(chunkPath).toBe(helper);
	if (chunkPath === undefined) throw new Error('Missing helper chunk');
	expect(findBundledGroups(chunkPath, overrides)).toEqual([panel]);
});

it('rejects an inlined formatShortId binding', (): void => {
	const overrides = new Map([
		[barrelPath, 'function formatShortId() {} export { formatShortId };'],
	]);
	expect(resolveExportedBindingSourceChunk(barrelPath, 'formatShortId', overrides)).toBeUndefined();
});
