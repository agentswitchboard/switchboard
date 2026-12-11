import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
	CanonicalJsonError,
	computeCanonicalIntentDigest,
	serializeCanonicalIntent,
	serializeCanonicalJson,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';

const intent: CanonicalIntent = {
	workspaceId: 'ws-1',
	attachmentId: 'att-1',
	accountId: 'acc-1',
	accountGeneration: 4,
	connectorUrl: 'https://mcp.linear.example/mcp',
	toolName: 'create_issue',
	canonicalArguments: { title: 'Bug', labels: ['p1', '雪'], meta: { z: null, a: 1.5 } },
	backendKind: 'remote_mcp',
};

/** Hand-written canonical bytes, hashed independently with node:crypto as the oracle. */
const frozenCanonicalText =
	'{"accountGeneration":4,"accountId":"acc-1","attachmentId":"att-1","backendKind":"remote_mcp",' +
	'"canonicalArguments":{"labels":["p1","雪"],"meta":{"a":1.5,"z":null},"title":"Bug"},' +
	'"connectorUrl":"https://mcp.linear.example/mcp","toolName":"create_issue","workspaceId":"ws-1"}';

describe('canonical intent digest', () => {
	it('serializes the eight committed fields with keys sorted at every depth', () => {
		// Act
		const text = serializeCanonicalIntent(intent);

		// Assert
		expect(text).toBe(frozenCanonicalText);
	});

	it('hashes to the independently computed SHA-256 of the frozen canonical bytes', async () => {
		// Act
		const digest = await computeCanonicalIntentDigest(intent);

		// Assert
		expect(digest).toBe(createHash('sha256').update(frozenCanonicalText, 'utf8').digest('hex'));
	});

	it('ignores argument insertion order', async () => {
		// Act
		const reordered = await computeCanonicalIntentDigest({
			...intent,
			canonicalArguments: { meta: { a: 1.5, z: null }, labels: ['p1', '雪'], title: 'Bug' },
		});

		// Assert
		expect(reordered).toBe(await computeCanonicalIntentDigest(intent));
	});

	it.each([
		[
			'one argument character',
			{ canonicalArguments: { title: 'Bum', labels: ['p1', '雪'], meta: { z: null, a: 1.5 } } },
		],
		['account generation', { accountGeneration: 5 }],
		['connector host', { connectorUrl: 'https://mcp.linear.example.attacker/mcp' }],
		['tool name', { toolName: 'delete_issue' }],
		['no-auth account', { accountId: null }],
	] as const)('changes when the %s changes', async (_label, change) => {
		// Act
		const changed = await computeCanonicalIntentDigest({ ...intent, ...change });

		// Assert
		expect(changed).not.toBe(await computeCanonicalIntentDigest(intent));
	});

	it('refuses values with no single canonical form', () => {
		// Act / Assert
		expect(() => serializeCanonicalJson({ count: Number.NaN })).toThrow(CanonicalJsonError);
		expect(() => serializeCanonicalJson({ count: Number.POSITIVE_INFINITY })).toThrow(
			CanonicalJsonError,
		);
	});
});
