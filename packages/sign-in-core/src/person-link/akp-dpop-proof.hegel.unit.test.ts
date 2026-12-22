import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import { assertNoDuplicateJsonObjectKeys } from '#sign-in-core/person-link/akp-dpop-proof';

const settings: Partial<hegel.Settings> = {
	testCases: 200,
	derandomize: true,
	database: hegel.Database.disabled,
};
const names = generators.text({ maxSize: 32 });
function escapedName(name: string): string {
	return (
		'"' +
		name
			.split('')
			.map((unit) => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'))
			.join('') +
		'"'
	);
}
function parsesAsObject(text: string): boolean {
	try {
		const parsed: unknown = JSON.parse(text);
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
	} catch {
		return false;
	}
}
function scanned(text: string): boolean {
	try {
		assertNoDuplicateJsonObjectKeys(text);
		return true;
	} catch {
		return false;
	}
}

it('agrees with JSON.parse for duplicate-free nested values, non-object roots and broken syntax', () => {
	hegel.test((testCase) => {
		const name = testCase.draw(names) + '😀\n\t\b\f\r"\\/';
		const number = testCase.draw(generators.integers({ minValue: -10000, maxValue: 10000 }));
		const leaf = JSON.stringify([name, number, null, true, false, { [name]: name }]);
		const depth = testCase.draw(generators.integers({ minValue: 0, maxValue: 16 }));
		const nested = '{"a":['.repeat(depth) + leaf + ']}'.repeat(depth);
		const text = ' \n{' + escapedName(name) + ' : ' + nested + ',"b":-0.25e+2}\r';
		const cut = testCase.draw(generators.integers({ minValue: 0, maxValue: text.length }));
		for (const value of [
			text,
			leaf,
			nested,
			text.slice(0, cut),
			text.slice(0, cut) + '!' + text.slice(cut),
			JSON.stringify(name),
		])
			expect(scanned(value)).toBe(parsesAsObject(value));
	}, settings);
});

it('refuses literal and escaped duplicates separated by distinct members at root and nested depths', () => {
	hegel.test((testCase) => {
		const name = testCase.draw(names) + '😀"\\\n';
		const depth = testCase.draw(generators.integers({ minValue: 1, maxValue: 20 }));
		const fillerCount = testCase.draw(generators.integers({ minValue: 0, maxValue: 16 }));
		const fillers = Array.from({ length: fillerCount }, (_, index) => `"filler${index}":true`);
		const first = JSON.stringify(name);
		for (const second of [first, escapedName(name)]) {
			const members = [first + ':[]', ...fillers, second + ':null'];
			const root = '{' + members.join(',') + '}';
			const nested = '{"x":['.repeat(depth) + root + ']}'.repeat(depth);
			for (const text of [root, nested]) {
				expect(parsesAsObject(text)).toBe(true);
				expect(() => assertNoDuplicateJsonObjectKeys(text)).toThrow('Duplicate JSON member');
			}
		}
	}, settings);
});
