import { readFile } from 'node:fs/promises';

import ts from 'typescript';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';

useControlledSignInClock();

it('production Worker composes only the ordinary HTTP and named management factories without an observer', async () => {
	const contents = await readFile(
		new URL('../../sign-in-host-cloudflare/src/index.ts', import.meta.url),
		'utf8',
	);
	const source = ts.createSourceFile(
		'production-worker.ts',
		contents,
		ts.ScriptTarget.Latest,
		true,
	);
	const calls: { readonly factory: string; readonly argumentCount: number }[] = [];
	function visit(node: ts.Node): void {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			['createSignInManagementBinding', 'createSignInHttpHandler'].includes(node.expression.text)
		) {
			// The HTTP handler's only admitted second-argument keys are `deferAfterResponse`, `composerProxy`, and `checkComposeRateLimit` (never an observer).
			const admittedHttpOptionNames = new Set([
				'deferAfterResponse',
				'composerProxy',
				'checkComposeRateLimit',
			]);
			const options = node.arguments[1];
			const onlyAdmittedHttpOptions =
				node.expression.text === 'createSignInHttpHandler' &&
				options !== undefined &&
				ts.isObjectLiteralExpression(options) &&
				options.properties.length > 0 &&
				options.properties.every(
					(property) =>
						(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
						ts.isIdentifier(property.name) &&
						admittedHttpOptionNames.has(property.name.text),
				);
			calls.push({
				factory: node.expression.text,
				argumentCount: node.arguments.length - (onlyAdmittedHttpOptions ? 1 : 0),
			});
		}
		ts.forEachChild(node, visit);
	}
	visit(source);
	expect(calls.map((call) => call.factory)).toEqual(
		expect.arrayContaining(['createSignInManagementBinding', 'createSignInHttpHandler']),
	);
	expect(calls.every((call) => call.argumentCount === 1)).toBe(true);
	expect(contents).not.toMatch(/observeManagement|management-observation-holds|test-fixtures/u);
});
