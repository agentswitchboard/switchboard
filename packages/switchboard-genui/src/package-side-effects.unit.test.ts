import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const sourceRoot = import.meta.dirname;

it('declares that unused modules may be dropped', (): void => {
	const manifest = z
		.object({ sideEffects: z.boolean() })
		.parse(JSON.parse(readFileSync(join(sourceRoot, '../package.json'), 'utf8')));
	expect(manifest.sideEffects).toBe(false);
});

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
		import './register-side-effect';
		import {} from '../register-side-effect';
		import type {} from './types';
		import '@agent-collaboration/switchboard-ui/styles.css';
		/* import './commented'; */
	`;
	const overrides = new Map([[join(sourceRoot, 'index.ts'), source]]);
	expect(findBareRelativeSideEffectImports(sourceRoot, overrides)).toEqual([
		'index.ts imports ./register-side-effect',
		'index.ts imports ../register-side-effect',
	]);
});
