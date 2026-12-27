import { expect, it } from 'vitest';

import { readToolInput, type ToolInputContent } from './tool-request-input';

function shown(content: ToolInputContent): unknown {
	return content.kind === 'raw'
		? content.text
		: content.members.map(({ name, value }) => [
				name,
				value.kind === 'string' ? { text: value.text } : value.raw,
			]);
}

it('takes numbers and nested values from the source, where parsing would change them', () => {
	const json =
		'{"id":9007199254740993,"ratio":1.0,"huge":1e400,"list":[1.0, {"deep":9007199254740993}],"off":false,"none":null}';
	expect(shown(readToolInput(json))).toEqual([
		['id', '9007199254740993'],
		['ratio', '1.0'],
		['huge', '1e400'],
		['list', '[1.0, {"deep":9007199254740993}]'],
		['off', 'false'],
		['none', 'null'],
	]);
});

it('keeps source order, equal names and names that JavaScript treats specially', () => {
	const json =
		'{"b":1,"10":2,"2":3,"__proto__":{"x":1},"constructor":"c","":"e"," ":4,"命令":5,"b":6}';
	expect(shown(readToolInput(json))).toEqual([
		['b', '1'],
		['10', '2'],
		['2', '3'],
		['__proto__', '{"x":1}'],
		['constructor', { text: 'c' }],
		['', { text: 'e' }],
		[' ', '4'],
		['命令', '5'],
		['b', '6'],
	]);
});

it.each(['command', 'CommandLine'])('puts %s first and leaves no other name out', (name) => {
	const json = `{"cwd":"/a","${name}":"ls","timeout":20}`;
	expect(shown(readToolInput(json))).toEqual([
		[name, { text: 'ls' }],
		['cwd', { text: '/a' }],
		['timeout', '20'],
	]);
});

it('decodes strings with their line breaks, quotes, braces and escapes', () => {
	const json = String.raw` { "a\"}" : "one\n two, \"}\\" , "b":"\u202e" } `;
	expect(shown(readToolInput(json))).toEqual([
		['a"}', { text: 'one\n two, "}\\' }],
		['b', { text: '\u202e' }],
	]);
});

it.each(['[1.0,2]', '"text"', '1.0', 'null', '{}', '', '{"a":1', '{"a":1}}', 'rm -rf /', ' {a:1}'])(
	'shows %j as it is, because it has no readable members',
	(json) => {
		expect(readToolInput(json)).toEqual({ kind: 'raw', text: json });
	},
);
