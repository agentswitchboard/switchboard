import { expect, it } from 'vitest';

import {
	auditChangeRowsOf,
	changeRecordsVisibleWith,
	describeChangeRecord,
} from '#sign-in-core/pages/islands/organization-admin-change-records';
import { personLinkCalls, type AuditRecord } from '#sign-in-core/person-link/person-link-calls';

const organizationId = '019a3dce-2000-7000-8000-000000000001';
const visible = '019a3dce-2000-7000-8000-000000000002';
const hidden = '019a3dce-2000-7000-8000-000000000003';
const future = {
	kind: 'future_policy_changed',
	id: '019a3dce-2000-7000-8000-000000000004',
	requestId: 'future-request',
	origin: { kind: 'automatic' },
	createdAtMillis: 1_796_000_000_000,
	privateDetail: 'internal',
};

function readFutureRecord(target: { workspaceId?: string; targetId?: string }): AuditRecord {
	const page = personLinkCalls.readOrganizationChangeRecords.answer.parse({
		result: 'records',
		records: [{ ...future, ...target }],
		next: null,
	});
	if (page.result !== 'records' || !page.records[0]) throw new Error('Missing audit record');
	return page.records[0];
}

it.each([
	[{ workspaceId: visible }, 'Design'],
	[{ targetId: visible }, 'Design'],
	[{ targetId: organizationId }, 'Example'],
	[{ targetId: 'unrecognized' }, 'Example'],
	[{}, 'Example'],
] as const)('shows a human event and a resolved subject for a future record %#', (target, name) => {
	const record = readFutureRecord(target);
	const rows = auditChangeRowsOf({
		records: [record],
		workspaces: [{ workspaceId: visible, name: 'Design', description: '', state: 'active' }],
		viewerPersonId: undefined,
		organizationId,
		organizationName: 'Example',
	});
	expect(rows[0]).toMatchObject({
		id: future.id,
		change: 'Organization event',
		changeTitle: 'Organization event',
		target: name,
		targetTitle: name,
		fullLine: expect.stringContaining(`Organization event ${name}`),
	});
	expect(describeChangeRecord(record)).toContain('Organization event');
	expect(describeChangeRecord(record)).not.toContain(future.kind);
	expect(JSON.stringify(rows)).not.toContain(future.kind);
});

it('hides future events when either reference is hidden or neither identifies the subject', () => {
	const workspace = readFutureRecord({ workspaceId: visible });
	const organization = readFutureRecord({ targetId: organizationId });
	const records = [
		workspace,
		readFutureRecord({ workspaceId: hidden }),
		readFutureRecord({ targetId: hidden }),
		readFutureRecord({ workspaceId: hidden, targetId: visible }),
		readFutureRecord({ workspaceId: visible, targetId: hidden }),
		readFutureRecord({}),
		organization,
	];

	expect(changeRecordsVisibleWith(records, new Set())).toStrictEqual(records);
	expect(changeRecordsVisibleWith(records, new Set([hidden]))).toStrictEqual([
		workspace,
		organization,
	]);
});
