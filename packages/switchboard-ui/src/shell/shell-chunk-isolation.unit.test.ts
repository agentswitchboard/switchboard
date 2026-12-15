import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const packageRoot = resolve(import.meta.dirname, '../..');
const sourceRoot = join(packageRoot, 'src');
const distDir = join(packageRoot, 'dist');

const barrelPath = join(distDir, 'shell.js');
const groupPrefixes = ['switchboard-shell-', 'workbench-shell-', 'workbench-layout-store-'];

it('keeps the public shell entry and its side-effect policy', (): void => {
	const manifest = z
		.object({
			sideEffects: z.array(z.string()),
			exports: z.record(z.string(), z.unknown()),
		})
		.parse(JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')));
	expect(manifest.sideEffects).toEqual(['**/*.css']);
	expect(manifest.exports['./shell']).toEqual({
		types: './dist/shell.d.ts',
		import: './dist/shell.js',
	});
});

it.skipIf(!existsSync(distDir))(
	'preserves exactly the shell runtime and declaration exports',
	(): void => {
		const index = join(sourceRoot, 'shell/index.ts');
		const source = readFileSync(index, 'utf8');
		const declarations = join(distDir, 'shell.d.ts');
		expect(collectExportedNames(barrelPath, readFileSync(barrelPath, 'utf8'), 'values')).toEqual(
			collectExportedNames(index, source, 'values'),
		);
		expect(collectExportedNames(declarations, readFileSync(declarations, 'utf8'), 'all')).toEqual(
			collectExportedNames(index, source, 'all'),
		);
	},
);

it.skipIf(!existsSync(distDir))(
	'delegates to distinct shell chunks and isolates independent groups',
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
				if (prefix === 'switchboard-shell-' || prefix === 'workbench-layout-store-') {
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
	const entry = join(distDir, 'switchboard-shell-entry.js');
	const dependency = join(distDir, 'workbench-shell-other.js');
	const overrides = new Map([
		[entry, "import './workbench-shell-other.js';"],
		[dependency, ''],
	]);
	expect(findBundledGroups(entry, overrides)).toEqual([entry, dependency]);
});

it('detects a group reached through a shared module', (): void => {
	const entry = join(distDir, 'switchboard-shell-entry.js');
	const dependency = join(distDir, 'workbench-layout-store-other.js');
	const overrides = new Map([
		[entry, "export * from './shared.js';"],
		[join(distDir, 'shared.js'), "import('./workbench-layout-store-other.js');"],
		[dependency, ''],
	]);
	expect(findBundledGroups(entry, overrides)).toEqual([entry, dependency]);
});
