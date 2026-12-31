import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

import { expect, it } from 'vitest';

import {
	decodePersonLinkReply,
	encodePersonLinkCall,
	type PersonLinkCallBody,
	type PersonLinkCallName,
	type PersonLinkCallOutcome,
} from '#sign-in-core/person-link/person-link-calls';

const organizationId = '019a3dce-2000-7000-8000-000000000001';
const correlationId = '019a3dce-2000-7000-8000-000000000002';
const operationId = '019a3dce-2000-7000-8000-000000000003';
const workspaceId = '019a3dce-2000-7000-8000-000000000004';
const threadId = '019a3dce-2000-7000-8000-000000000005';
const call = 'readOrganizationChangeRecords';

// Each entry needs a fresh module cache so an earlier import cannot mask a late configuration.
const wireEntryProbe = new URL(
	'data:text/javascript,' +
		encodeURIComponent(`
	import { parentPort, workerData } from 'node:worker_threads';
	let functionCalls = 0;
	let earlyReads = 0;
	let reads = 0;
	let config;
	Object.defineProperty(globalThis, '__zod_globalConfig', {
		get() { return config; },
		set(value) {
			config = new Proxy(value, {
				get(target, key) {
					if (key === 'jitless') {
						reads++;
						if (target.jitless !== true) earlyReads++;
					}
					return Reflect.get(target, key);
				},
			});
		},
	});
	function blocked() {
		functionCalls++;
		throw new EvalError('Dynamic code generation is disabled');
	}
	globalThis.Function = new Proxy(Function, { apply: blocked, construct: blocked });
	await import(workerData);
	if (reads === 0) throw new Error('No Zod schema read the jitless setting during import');
	parentPort.postMessage({ earlyReads, functionCalls, jitless: config.jitless });
`),
);

it.each([
	'./person-link-calls.ts',
	'./mcp-person-wire.ts',
	'./person-approval-wire.ts',
	'./approval-leases/approval-leases-wire.ts',
	'./session-approvals-wire.ts',
	'./workspace-boards-wire.ts',
	'./workspace-membership-wire.ts',
])('initializes Zod before constructing schemas in %s', async (entry) => {
	const worker = new Worker(wireEntryProbe, {
		execArgv: [],
		workerData: new URL(entry, import.meta.url).href,
	});
	try {
		const [observation]: unknown[] = await once(worker, 'message');
		expect(observation).toStrictEqual({ earlyReads: 0, functionCalls: 0, jitless: true });
	} finally {
		await worker.terminate();
	}
});

function expectEncodedBody<Name extends PersonLinkCallName>(
	name: Name,
	body: PersonLinkCallBody<Name>,
): void {
	const frame = encodePersonLinkCall({ call: name, correlationId, organizationId, body });
	expect(JSON.parse(frame)).toStrictEqual({
		kind: 'callCentral',
		correlationId,
		request: { call: name, envelope: { target: organizationId, body } },
	});
}

it.each([
	['listApprovalLeases', { includeEnded: true, limit: 50 }, { workspaceId: null, cursor: null }],
	['listPersonApprovals', { filter: 'all' }, { cursor: null, sessionId: null }],
	['listOrganizationWorkspaces', { operationId, limit: 10 }, { after: null }],
	['readOrganizationChangeRecords', { limit: 10 }, { after: null }],
	['listWorkspaceThreads', { operationId, workspaceId, limit: 10 }, { after: null }],
	[
		'listThreadPosts',
		{ operationId, workspaceId, threadId, limit: 10 },
		{ cursor: null, order: null },
	],
	['fetchPersonInbox', { operationId, limit: 10 }, { workspaceId: null, after: null }],
] as const)('preserves omitted and explicit null fields on %s', (name, required, nullable) => {
	expectEncodedBody(name, required);
	expectEncodedBody(name, { ...required, ...nullable });
});

it('sends both ordering keys when resuming a workspace thread listing', () => {
	expectEncodedBody('listWorkspaceThreads', {
		operationId,
		workspaceId,
		limit: 10,
		after: { lastActivityAtMs: 1_796_000_000_000, threadId },
	});
});

function decodeResult(
	result: unknown,
	extra: Record<string, unknown> = {},
): PersonLinkCallOutcome<typeof call> {
	return decodePersonLinkReply({
		call,
		correlationId,
		organizationId,
		text: JSON.stringify({ kind: 'centralCallReply', correlationId, result, ...extra }),
	});
}

it('accepts only Central’s three authority lapse causes and keeps the envelope and refusal closed', () => {
	for (const cause of ['revoked', 'expired', 'inactive']) {
		const reason = { kind: 'authorityLapsed', cause };
		expect(decodeResult({ kind: 'refused', reason })).toStrictEqual({ kind: 'refused', reason });
	}
	const violation = { kind: 'protocol-violation', detail: 'reply frame shape' };
	for (const reason of [
		{ kind: 'authorityLapsed', cause: 'unknown' },
		{ kind: 'wrongTarget', extra: true },
		{ kind: 'futureRefusal' },
	]) {
		expect(decodeResult({ kind: 'refused', reason })).toStrictEqual(violation);
	}
	expect(
		decodeResult({ kind: 'refused', reason: { kind: 'wrongTarget' } }, { extra: true }),
	).toStrictEqual(violation);
});

const header = {
	id: operationId,
	requestId: correlationId,
	origin: { kind: 'automatic' },
	createdAtMillis: 1_796_000_000_000,
};

function decodeRecords(records: readonly unknown[]): PersonLinkCallOutcome<typeof call> {
	const body = { result: 'records', records, next: null };
	return decodeResult({
		kind: 'answered',
		reply: { call, envelope: { target: organizationId, body } },
	});
}

it.each([
	{ kind: 'machineAllowanceChanged', workspaceId, machineId: threadId, state: 'active' },
	{ kind: 'organizationProvisioned', targetId: organizationId },
	{ kind: 'stampRenewed', targetId: organizationId },
	{ kind: 'workspaceCreated', targetId: workspaceId },
	{ kind: 'machineEnrolled', targetId: threadId },
	{ kind: 'machineRevoked', targetId: threadId },
	{ kind: 'machineExpired', targetId: threadId },
])('keeps $kind strict even when an invalid record has a valid audit header', (fields) => {
	const record = { ...header, ...fields };
	expect(decodeRecords([record])).toStrictEqual({
		kind: 'answered',
		answer: { result: 'records', records: [record], next: null },
	});
	for (const invalid of [
		{ ...record, extra: true },
		{ ...header, kind: fields.kind },
	]) {
		expect(decodeRecords([invalid])).toStrictEqual({
			kind: 'protocol-violation',
			detail: 'answer shape',
		});
	}
});

it('keeps a mixed page, projecting only display fields for future events', () => {
	const known = { ...header, kind: 'workspaceCreated', targetId: workspaceId };
	const future = {
		...header,
		id: threadId,
		kind: 'futurePolicyChanged',
		workspaceId,
		details: 'private',
	};
	expect(decodeRecords([known, future])).toStrictEqual({
		kind: 'answered',
		answer: {
			result: 'records',
			records: [
				known,
				{
					...header,
					id: threadId,
					kind: 'unknown',
					rawKind: 'futurePolicyChanged',
					workspaceId,
					targetId: null,
				},
			],
			next: null,
		},
	});
});

it.each([
	{ kind: '' },
	{ id: 'bad' },
	{ origin: { kind: 'automatic', extra: true } },
	{ createdAtMillis: 1.5 },
	{ targetId: 123 },
	{ workspaceId: false },
	{ kind: 'workspaceCreated', targetId: 123 },
])('refuses malformed audit data %#', (change) => {
	expect(decodeRecords([{ ...header, kind: 'futurePolicyChanged', ...change }])).toStrictEqual({
		kind: 'protocol-violation',
		detail: 'answer shape',
	});
});

it('preserves both lease targets and the operation IDs on writes', () => {
	expectEncodedBody('grantApprovalLease', {
		target: { kind: 'topSession', workspaceId, sessionId: threadId },
		durationPreset: '24h',
		operationId,
	});
	expectEncodedBody('grantApprovalLease', {
		target: { kind: 'workspaceRoot', workspaceId },
		durationPreset: '1h',
		operationId,
	});
	expectEncodedBody('revokeApprovalLease', { approvalGrantLeaseId: threadId, operationId });
});
