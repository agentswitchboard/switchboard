// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { sharedPortalApproval } from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';

import { readMcpToolArguments } from './mcp-tool-arguments-reader';
import {
	organizationId,
	scriptedCentral,
	type ScriptedReply,
} from './organization-admin-test-harness';
import { createPersonLinkStore } from './person-link-store';

const { approvalId } = sharedPortalApproval;
const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).byteLength;

interface Part {
	readonly text: string;
	readonly fromByte: number;
	readonly nextByte: number | null;
	readonly totalBytes: number;
}
function reply(part: Part): ScriptedReply {
	return {
		kind: 'answer',
		body: { result: 'toolArguments', arguments: { kind: 'part', ...part } },
	};
}
function refusal(kind: string): ScriptedReply {
	return { kind: 'answer', body: { result: 'refused', reason: { kind } } };
}

/** Cuts the text at Central's part size, always between two characters. */
function centralParts(text: string, partBytes = 128 * 1024): readonly Part[] {
	const parts: Part[] = [];
	const totalBytes = bytesOf(text);
	let held = '';
	let heldBytes = 0;
	let fromByte = 0;
	for (const character of text) {
		const size = bytesOf(character);
		if (heldBytes + size > partBytes) {
			parts.push({ text: held, fromByte, nextByte: fromByte + heldBytes, totalBytes });
			fromByte += heldBytes;
			held = '';
			heldBytes = 0;
		}
		held += character;
		heldBytes += size;
	}
	return [...parts, { text: held, fromByte, nextByte: null, totalBytes }];
}

/** Reads over the real call codec and query link; `answer` is Central's reply to each position. */
async function read(
	answer: (fromByte: unknown, call: number) => ScriptedReply,
	signal?: AbortSignal,
): Promise<{
	readonly result: Awaited<ReturnType<typeof readMcpToolArguments>>;
	readonly asked: readonly unknown[];
}> {
	const asked: unknown[] = [];
	const central = scriptedCentral({
		reply: ({ body }) => {
			asked.push(body['fromByte']);
			return answer(body['fromByte'], asked.length);
		},
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	try {
		const result = await readMcpToolArguments({
			link: store.checked,
			approvalId,
			...(signal === undefined ? {} : { signal }),
		});
		return { result, asked };
	} finally {
		store.close();
	}
}

it('joins multibyte parts over 128 KiB by Central’s byte positions, character for character', async () => {
	// 3-byte and 4-byte characters, so byte positions and string positions part ways at once.
	const rawJson = `{"id":9007199254740993,"ratio":1.0,"z":"${'命令🚀é'.repeat(30_000)}","a":" \\u202e\u202e"}`;
	const parts = centralParts(rawJson);
	expect(parts.length).toBeGreaterThan(2);
	expect(parts[1]?.fromByte).not.toBe(parts[0]?.text.length);

	const { result, asked } = await read((fromByte) => {
		const part = parts.find((candidate) => candidate.fromByte === fromByte);
		return part === undefined ? refusal('invalidPosition') : reply(part);
	});

	expect(asked).toEqual([0, ...parts.flatMap(({ nextByte }) => nextByte ?? [])]);
	expect(result).toEqual({ kind: 'complete', rawJson, totalBytes: bytesOf(rawJson) });
});

const half = { text: '{"a":"é', fromByte: 0, nextByte: 8, totalBytes: 10 };
const rest = { text: '"}', fromByte: 8, nextByte: null, totalBytes: 10 };

it('reads the two halves that the broken sequences below are made from', async () => {
	const { result } = await read((fromByte) => reply(fromByte === 0 ? half : rest));
	expect(result).toEqual({ kind: 'complete', rawJson: '{"a":"é"}', totalBytes: 10 });
});

it.each([
	['starts elsewhere', { ...rest, fromByte: 7 }],
	['changes the whole length', { ...rest, totalBytes: 11 }],
	['is shorter than it says', { ...rest, text: '"' }],
	['is longer than it says', { ...rest, text: '" }' }],
	['ends the text early', { ...rest, text: '"', nextByte: null }],
	['points behind itself', { ...rest, nextByte: 8 }],
	['points past the end', { ...rest, nextByte: 10 }],
])('returns no text when the second part %s', async (_name, second) => {
	const { result } = await read((fromByte) => reply(fromByte === 0 ? half : second));
	expect(result).toEqual({ kind: 'error', reason: 'continuity-mismatch' });
});

it('refuses a first part measured in string positions instead of bytes', async () => {
	const { asked, result } = await read(() => reply({ ...half, nextByte: half.text.length }));
	expect(result).toEqual({ kind: 'error', reason: 'continuity-mismatch' });
	expect(asked).toEqual([0]);
});

it.each([
	['notFound', refusal('notFound'), 'not-found'],
	['notPermitted', refusal('notPermitted'), 'not-permitted'],
	['a refused call', { kind: 'refuse', reason: { kind: 'notPermitted' } }, 'not-permitted'],
	['invalidPosition', refusal('invalidPosition'), 'continuity-mismatch'],
	['a fault', { kind: 'refuse', reason: { kind: 'centralFault' } }, 'unavailable'],
	['another reply', { kind: 'answer', body: { result: 'accounts', accounts: [] } }, 'unavailable'],
	['a closed link', { kind: 'close', code: 4104 }, 'unavailable'],
] as const)('keeps nothing of the first part after %s', async (_name, second, reason) => {
	const { result } = await read((fromByte) => (fromByte === 0 ? reply(half) : second));
	expect(result).toEqual({ kind: 'error', reason });
});

it('says that the arguments expired, also between two parts', async () => {
	const expired: ScriptedReply = {
		kind: 'answer',
		body: { result: 'toolArguments', arguments: { kind: 'expired' } },
	};
	expect((await read(() => expired)).result).toEqual({ kind: 'expired' });
	expect((await read((fromByte) => (fromByte === 0 ? reply(half) : expired))).result).toEqual({
		kind: 'expired',
	});
});

it('asks for no further part once the card is gone', async () => {
	const controller = new AbortController();
	const { asked, result } = await read(() => {
		controller.abort();
		return reply(half);
	}, controller.signal);
	expect(result).toEqual({ kind: 'error', reason: 'unavailable' });
	expect(asked).toEqual([0]);
});
