import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';

type Gate =
	| 'accent badge'
	| 'positive toggle'
	| 'handmade success alert'
	| 'incomplete confirmation'
	| 'global confirm';
type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function attribute(node: Opening, name: string): ts.JsxAttribute | undefined {
	return node.attributes.properties.find(
		(prop): prop is ts.JsxAttribute => ts.isJsxAttribute(prop) && prop.name.getText() === name,
	);
}

function strings(node: ts.Node | undefined): string[] {
	if (!node) return [];
	if (ts.isStringLiteralLike(node)) return [node.text];
	if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node))
		return strings(node.expression);
	if (ts.isCallExpression(node) && node.expression.getText() === 'cn')
		return node.arguments.flatMap(strings);
	if (ts.isConditionalExpression(node))
		return [...strings(node.whenTrue), ...strings(node.whenFalse)];
	return [];
}

function complete(node: Opening, name: string): boolean {
	const value = attribute(node, name)?.initializer;
	if (!value) return false;
	if (ts.isStringLiteral(value)) return value.text.trim().length > 0;
	if (!ts.isJsxExpression(value) || !value.expression) return false;
	const expr = value.expression;
	if (ts.isConditionalExpression(expr))
		return populated(expr.whenTrue) && populated(expr.whenFalse);
	return populated(expr);
}

function populated(expr: ts.Expression): boolean {
	if (
		ts.isParenthesizedExpression(expr) ||
		ts.isAsExpression(expr) ||
		ts.isSatisfiesExpression(expr)
	)
		return populated(expr.expression);
	if (ts.isArrayLiteralExpression(expr))
		return expr.elements.length > 0 && expr.elements.every(populated);
	if (ts.isStringLiteralLike(expr)) return expr.text.trim().length > 0;
	return !['null', 'undefined', 'false'].includes(expr.getText());
}

function checkElement(node: Opening, auth: boolean): Gate | undefined {
	const tag = node.tagName.getText();
	const values = (name: string): string[] => strings(attribute(node, name)?.initializer);
	if (tag === 'Badge' && values('variant').includes('accent')) return 'accent badge';
	if (tag === 'Button' && attribute(node, 'aria-pressed') && values('variant').includes('positive'))
		return 'positive toggle';
	if (
		tag === 'div' &&
		values('role').some((role: string): boolean => role === 'alert' || role === 'status') &&
		values('className').some((classes: string): boolean =>
			classes.split(/\s+/u).includes('bg-positive-tint'),
		)
	)
		return 'handmade success alert';
	if (auth && (tag === 'DestructiveConfirmDialog' || tag === 'ConfirmedDestructiveButton')) {
		const direct = tag === 'DestructiveConfirmDialog';
		if (
			!complete(node, direct ? 'consequences' : 'dialogConsequences') ||
			!complete(node, direct ? 'reversibility' : 'dialogReversibility')
		)
			return 'incomplete confirmation';
	}
	return undefined;
}

// Bind each file without the DOM library so an unbound identifier has no declaration.
function violations(source: string, auth = true, file = 'fixture.tsx'): Gate[] {
	const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const failures: Gate[] = [];
	let checker: ts.TypeChecker | undefined;
	function isGlobalConfirm(call: ts.CallExpression): boolean {
		const target = call.expression;
		if (ts.isPropertyAccessExpression(target))
			return (
				['window', 'globalThis'].includes(target.expression.getText()) &&
				target.name.text === 'confirm'
			);
		if (!ts.isIdentifier(target) || target.text !== 'confirm') return false;
		if (!checker) {
			const options: ts.CompilerOptions = {
				noLib: true,
				noResolve: true,
				types: [],
				jsx: ts.JsxEmit.Preserve,
			};
			const host = ts.createCompilerHost(options);
			host.getSourceFile = (name: string): ts.SourceFile | undefined =>
				name === file ? tree : undefined;
			checker = ts.createProgram([file], options, host).getTypeChecker();
		}
		return checker.getSymbolAtLocation(target) === undefined;
	}
	function visit(node: ts.Node): void {
		if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
			const failure = checkElement(node, auth);
			if (failure) failures.push(failure);
		}
		if (ts.isCallExpression(node) && isGlobalConfirm(node)) failures.push('global confirm');
		ts.forEachChild(node, visit);
	}
	visit(tree);
	return failures;
}

it('checks semantic colors and confirmation safety in both UI packages', (): void => {
	const failures: string[] = [];
	for (const pkg of ['switchboard-ui', 'switchboard-auth-ui']) {
		const files = globSync('**/*.{ts,tsx}', { cwd: resolve('packages', pkg, 'src') }).filter(
			(file: string): boolean => !file.includes('.test.') && !file.includes('.spec.'),
		);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const source = readFileSync(resolve('packages', pkg, 'src', file), 'utf8');
			for (const failure of violations(source, pkg === 'switchboard-auth-ui', file))
				failures.push(pkg + '/' + file + ' ' + failure);
		}
	}
	expect(failures).toEqual([]);
});

it.each([
	['<Badge variant="accent"/>', 'accent badge'],
	['<div role="alert" className={cn("rounded","bg-positive-tint")}/>', 'handmade success alert'],
	[
		'<DestructiveConfirmDialog consequences={[] as const} reversibility="Restore"/>',
		'incomplete confirmation',
	],
	['<Button variant={on?"positive":"outline"} aria-pressed={on}/>', 'positive toggle'],
	['<div role="status" className="flex bg-positive-tint"/>', 'handmade success alert'],
	[
		'<DestructiveConfirmDialog consequences={[]} reversibility="Restore"/>',
		'incomplete confirmation',
	],
	[
		'<ConfirmedDestructiveButton dialogConsequences={["Lost"]} dialogReversibility=" "/>',
		'incomplete confirmation',
	],
	["window.confirm('x')", 'global confirm'],
	["globalThis.confirm('x')", 'global confirm'],
	["confirm('x')", 'global confirm'],
])('rejects %s', (source: string, gate: string): void => {
	expect(violations(source)).toEqual([gate]);
});

it('resolves local declarations, parameters and destructuring within their own scopes', (): void => {
	expect(violations('const confirm = () => true; confirm();')).toEqual([]);
	expect(
		violations('function accept(confirm){confirm()} function call({confirm}){confirm()} confirm()'),
	).toEqual(['global confirm']);
});
