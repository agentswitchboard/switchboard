import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
	CanonicalJsonError,
	computeCanonicalIntentDigest,
	serializeCanonicalIntent,
	serializeCanonicalJson,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import { centralArmedDispatchSchema } from '#tool-vault-core/central-portal-rpc-contracts';

const intent: CanonicalIntent = {
	workspaceId: '01900000-0000-7000-8000-00000000005a',
	attachmentId: '01900000-0000-7000-8000-0000000000a7',
	accountId: '01900000-0000-7000-8000-000000000acc',
	accountGeneration: 4,
	connectorUrl: 'https://mcp.linear.example/mcp',
	toolName: 'create_issue',
	canonicalArguments: { title: 'Bug', labels: ['p1', '雪'], meta: { z: null, a: 1.5 } },
	backendKind: 'remote_mcp',
};

/** Hand-written canonical bytes, hashed independently with node:crypto as the oracle. */
const frozenCanonicalText =
	'{"accountGeneration":4,"accountId":"01900000-0000-7000-8000-000000000acc",' +
	'"attachmentId":"01900000-0000-7000-8000-0000000000a7","backendKind":"remote_mcp",' +
	'"canonicalArguments":{"labels":["p1","雪"],"meta":{"a":1.5,"z":null},"title":"Bug"},' +
	'"connectorUrl":"https://mcp.linear.example/mcp","toolName":"create_issue",' +
	'"workspaceId":"01900000-0000-7000-8000-00000000005a"}';

describe('canonical intent digest', () => {
	it('serializes the eight committed fields with keys sorted at every depth', () => {
		// Act
		const text = serializeCanonicalIntent(intent);

		// Assert
		expect(text).toBe(frozenCanonicalText);
	});

	it('hashes to the independently computed SHA-512 of the frozen canonical bytes', async () => {
		// Act
		const digest = await computeCanonicalIntentDigest(intent);

		// Assert
		expect(digest).toMatch(/^[0-9a-f]{128}$/u);
		expect(digest).toBe(
			'4f408448d9acd524f2ad0d1d6fa7bd8eecdf400dc67f66fab11d3e996ed9f9a8f318ab03f224789c49a455b280510dcceab46f4d237bda3cdb83d3804a8b1580',
		);
		expect(digest).toBe(createHash('sha512').update(frozenCanonicalText, 'utf8').digest('hex'));
	});

	it('accepts an armed SHA-512 intent and rejects the legacy 64-hex digest', async (): Promise<void> => {
		const dispatch = {
			...intent,
			backendKind: 'remoteMcp',
			orgId: 'example-org',
			operationId: '01900000-0000-7000-8000-000000000001',
			dispatchLeaseId: '01900000-0000-7000-8000-000000000002',
			armedDeadline: '2027-01-15T08:01:00Z',
			allowedHosts: ['mcp.linear.example'],
			intentDigest: await computeCanonicalIntentDigest(intent),
		};
		expect(centralArmedDispatchSchema.parse(dispatch)).toEqual(dispatch);
		expect(
			centralArmedDispatchSchema.safeParse({ ...dispatch, intentDigest: 'a'.repeat(64) }).success,
		).toBe(false);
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
