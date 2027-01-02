import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { expect, it } from 'vitest';

type Gate =
	| 'accent badge'
	| 'bespoke chip class'
	| 'raw status badge'
	| 'invalid chip family tone'
	| 'positive toggle'
	| 'handmade success alert'
	| 'incomplete confirmation'
	| 'global confirm';
type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const BESPOKE_CHIP_CLASSES: ReadonlySet<string> = new Set([
	'portal-badge',
	'bg-portal-tint',
	'border-portal-border',
	'text-portal-text',
]);
const HANDMADE_PILL_TAGS: ReadonlySet<string> = new Set(['span', 'div', 'p']);
const SEMANTIC_TINT_CLASSES: ReadonlySet<string> = new Set([
	'bg-positive-tint',
	'bg-destructive-tint',
	'bg-warning-tint',
	'bg-primary-tint',
	'bg-composer-tint',
]);
const RAW_STATUS_BADGE_VARIANTS: ReadonlySet<string> = new Set(['positive', 'destructive']);
const RAW_STATUS_BADGE_EXEMPT_FILES: ReadonlySet<string> = new Set([
	'chips/status-badge.tsx',
	'chips/entity-chip.tsx',
]);
const INVALID_ENTITY_CHIP_KINDS: ReadonlySet<string> = new Set([
	'positive',
	'destructive',
	'warning',
	'accent',
]);
const INVALID_STATUS_BADGE_TONES: ReadonlySet<string> = new Set(['info', 'composer', 'accent']);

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

function shouldCheckRawStatusBadge(checkConsumerGates: boolean, file: string): boolean {
	if (checkConsumerGates) return true;
	return !RAW_STATUS_BADGE_EXEMPT_FILES.has(file.replaceAll('\\', '/'));
}

function checkElement(
	node: Opening,
	checkConsumerGates: boolean,
	checkRawStatusBadge: boolean,
): Gate[] {
	const found: Gate[] = [];
	const tag = node.tagName.getText();
	const values = (name: string): string[] => strings(attribute(node, name)?.initializer);
	const classTokens = new Set(
		values('className').flatMap((classes: string): string[] => classes.split(/\s+/u)),
	);
	if (tag === 'Badge' && values('variant').includes('accent')) found.push('accent badge');
	if (
		checkRawStatusBadge &&
		tag === 'Badge' &&
		values('variant').some((variant) => RAW_STATUS_BADGE_VARIANTS.has(variant))
	)
		found.push('raw status badge');
	const hasRetiredChipClass = [...classTokens].some((token) => BESPOKE_CHIP_CLASSES.has(token));
	const hasHandmadeColoredPill =
		checkConsumerGates &&
		HANDMADE_PILL_TAGS.has(tag) &&
		!values('aria-hidden').includes('true') &&
		classTokens.has('rounded-full') &&
		classTokens.has('border') &&
		[...classTokens].some((token) => SEMANTIC_TINT_CLASSES.has(token));
	if (hasRetiredChipClass || hasHandmadeColoredPill) found.push('bespoke chip class');
	if (
		(tag === 'EntityChip' && values('kind').some((kind) => INVALID_ENTITY_CHIP_KINDS.has(kind))) ||
		(tag === 'StatusBadge' && values('tone').some((tone) => INVALID_STATUS_BADGE_TONES.has(tone)))
	)
		found.push('invalid chip family tone');
	if (tag === 'Button' && attribute(node, 'aria-pressed') && values('variant').includes('positive'))
		found.push('positive toggle');
	if (
		tag === 'div' &&
		values('role').some((role: string): boolean => role === 'alert' || role === 'status') &&
		classTokens.has('bg-positive-tint')
	)
		found.push('handmade success alert');
	if (
		checkConsumerGates &&
		(tag === 'DestructiveConfirmDialog' || tag === 'ConfirmedDestructiveButton')
	) {
		const direct = tag === 'DestructiveConfirmDialog';
		if (
			!complete(node, direct ? 'consequences' : 'dialogConsequences') ||
			!complete(node, direct ? 'reversibility' : 'dialogReversibility')
		)
			found.push('incomplete confirmation');
	}
	return found;
}

// Bind each file without the DOM library so an unbound identifier has no declaration.
function violations(source: string, checkConsumerGates = true, file = 'fixture.tsx'): Gate[] {
	const checkRawStatusBadge = shouldCheckRawStatusBadge(checkConsumerGates, file);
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
	function isAccentBadge(call: ts.CallExpression): boolean {
		const options = call.arguments[0];
		return (
			call.expression.getText() === 'badgeVariants' &&
			options !== undefined &&
			ts.isObjectLiteralExpression(options) &&
			options.properties.some(
				(prop) =>
					ts.isPropertyAssignment(prop) &&
					(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
					prop.name.text === 'variant' &&
					strings(prop.initializer).includes('accent'),
			)
		);
	}
	function isRawStatusBadgeVariants(call: ts.CallExpression): boolean {
		const options = call.arguments[0];
		return (
			checkRawStatusBadge &&
			call.expression.getText() === 'badgeVariants' &&
			options !== undefined &&
			ts.isObjectLiteralExpression(options) &&
			options.properties.some(
				(prop) =>
					ts.isPropertyAssignment(prop) &&
					(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
					prop.name.text === 'variant' &&
					strings(prop.initializer).some((variant) => RAW_STATUS_BADGE_VARIANTS.has(variant)),
			)
		);
	}
	function isInvalidEntityChipVariants(call: ts.CallExpression): boolean {
		const options = call.arguments[0];
		return (
			call.expression.getText() === 'entityChipVariants' &&
			options !== undefined &&
			ts.isObjectLiteralExpression(options) &&
			options.properties.some(
				(prop) =>
					ts.isPropertyAssignment(prop) &&
					(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
					prop.name.text === 'kind' &&
					strings(prop.initializer).some((kind) => INVALID_ENTITY_CHIP_KINDS.has(kind)),
			)
		);
	}
	function visit(node: ts.Node): void {
		if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
			failures.push(...checkElement(node, checkConsumerGates, checkRawStatusBadge));
		}
		if (ts.isCallExpression(node)) {
			if (isGlobalConfirm(node)) failures.push('global confirm');
			if (isAccentBadge(node)) failures.push('accent badge');
			if (isRawStatusBadgeVariants(node)) failures.push('raw status badge');
			if (isInvalidEntityChipVariants(node)) failures.push('invalid chip family tone');
		}
		ts.forEachChild(node, visit);
	}
	visit(tree);
	return failures;
}

it('checks semantic colors and confirmation safety across the UI packages and sign-in pages', (): void => {
	const failures: string[] = [];
	for (const pkg of [
		'switchboard-ui',
		'switchboard-auth-ui',
		'switchboard-genui',
		'oauth-approval-ui',
		'switchboard-ui-demo',
		'sign-in-core',
	]) {
		const root = resolve('packages', pkg, 'src', pkg === 'sign-in-core' ? 'pages' : '.');
		const files = globSync('**/*.{ts,tsx}', { cwd: root }).filter(
			(file: string): boolean =>
				!file.includes('.test.') && !file.includes('.spec.') && !file.includes('-test-harness.'),
		);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const source = readFileSync(resolve(root, file), 'utf8');
			for (const failure of violations(source, pkg !== 'switchboard-ui', file))
				failures.push(pkg + '/' + file + ' ' + failure);
		}
	}
	expect(failures).toEqual([]);
});

it.each([
	["badgeVariants({ variant: 'accent' })", 'accent badge'],
	['<Badge variant="accent"/>', 'accent badge'],
	['<Badge variant="positive">Machine login</Badge>', 'raw status badge'],
	['<Badge variant={ok ? "destructive" : "neutral"}/>', 'raw status badge'],
	["badgeVariants({ variant: 'positive' })", 'raw status badge'],
	['<span className="portal-badge"/>', 'bespoke chip class'],
	['<span className={cn("font-mono", "text-portal-text")}/>', 'bespoke chip class'],
	['<span className="bg-portal-tint border-portal-border"/>', 'bespoke chip class'],
	[
		'<span className="inline-flex rounded-full border bg-positive-tint text-positive">Active</span>',
		'bespoke chip class',
	],
	['<div className={cn("rounded-full border", "bg-destructive-tint")}/>', 'bespoke chip class'],
	['<EntityChip kind="positive"/>', 'invalid chip family tone'],
	['<EntityChip kind={ok ? "destructive" : "neutral"}/>', 'invalid chip family tone'],
	['<EntityChip kind="warning"/>', 'invalid chip family tone'],
	['<EntityChip kind="accent"/>', 'invalid chip family tone'],
	["entityChipVariants({ kind: 'destructive' })", 'invalid chip family tone'],
	['<StatusBadge tone="info"/>', 'invalid chip family tone'],
	['<StatusBadge tone="composer"/>', 'invalid chip family tone'],
	['<StatusBadge tone="accent"/>', 'invalid chip family tone'],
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

it('rejects raw status badges inside switchboard-ui outside chip primitives', (): void => {
	expect(
		violations(
			'<Badge variant="positive">Active</Badge>',
			false,
			'markdown/floating-nudge-composer.tsx',
		),
	).toEqual(['raw status badge']);
	expect(
		violations(
			"badgeVariants({ variant: 'destructive' })",
			false,
			'topology/switchboard-graph-canvas.tsx',
		),
	).toEqual(['raw status badge']);
	expect(
		violations('<Badge variant="positive">Active</Badge>', false, 'chips/status-badge.tsx'),
	).toEqual([]);
	expect(
		violations("badgeVariants({ variant: 'positive' })", false, 'chips/entity-chip.tsx'),
	).toEqual([]);
});
