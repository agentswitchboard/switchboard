import { expect, it } from 'vitest';
import { z } from 'zod';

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

it('constructs the shared Person Link codecs with jitless parsing enabled', () => {
	expect(z.config().jitless).toBe(true);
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
