import { expect, it, vi } from 'vitest';

import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	organizationId,
	scriptedCentral,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import {
	decideSessionApproval,
	listMyMachineSessionApprovals,
	readSessionApproval,
	withdrawSessionApproval,
} from '#sign-in-core/person-link/session-approvals-client';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
	sessionApprovalOperationId,
	sessionWorkspaceId,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

it('carries the cursor and filters forward and returns the combined pages', async () => {
	const cursor = {
		ownerPersonId: admissionApproval.ownerPersonId,
		approvalId: admissionApproval.approvalId,
	};
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body['after'] === null
					? { result: 'page', approvals: [admissionApproval], next: cursor }
					: { result: 'page', approvals: [createSessionApproval], next: null },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const filters = { workspaceId: sessionWorkspaceId, kind: null };
	expect(await listMyMachineSessionApprovals(link, filters)).toEqual({
		kind: 'loaded',
		approvals: [admissionApproval, createSessionApproval],
		hasMore: false,
		nextCursor: null,
	});
	expect(central.sent.map(({ call, body }) => ({ call, body }))).toEqual(
		[null, cursor].map((after) => ({
			call: 'personSessionApproval',
			body: { operation: 'listMyMachineSessionApprovals', ...filters, after, limit: 100 },
		})),
	);
});

it('bounds an advancing page walk and rejects a stalled cursor', async () => {
	for (const stalled of [false, true]) {
		let pages = 0;
		const central = scriptedCentral({
			reply: () => {
				pages += 1;
				return {
					kind: 'answer',
					body: {
						result: 'page',
						approvals: [],
						next: {
							ownerPersonId: admissionApproval.ownerPersonId,
							approvalId:
								'01890f2e-7b4c-7cc0-98c4-' + String(stalled ? 1 : pages).padStart(12, '0'),
						},
					},
				};
			},
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		expect(await listMyMachineSessionApprovals(link)).toEqual(
			stalled
				? { kind: 'unavailable' }
				: {
						kind: 'loaded',
						approvals: [],
						hasMore: true,
						nextCursor: {
							ownerPersonId: admissionApproval.ownerPersonId,
							approvalId: '01890f2e-7b4c-7cc0-98c4-000000000010',
						},
					},
		);
		expect(central.sent).toHaveLength(stalled ? 2 : 10);
	}
});

it('resumes at row 1,001 using the ordinary listing cursor', async () => {
	const rows = Array.from({ length: 1101 }, (_, index) => ({
		...admissionApproval,
		approvalId: `01890f2e-7b4c-7cc0-98c4-${String(index + 1).padStart(12, '0')}`,
	}));
	const central = scriptedCentral({
		reply: ({ body }) => {
			const after = body['after'];
			const start =
				after !== null && typeof after === 'object' && 'approvalId' in after
					? rows.findIndex((row) => row.approvalId === after.approvalId) + 1
					: 0;
			const approvals = rows.slice(start, start + 100);
			const last = approvals.at(-1);
			const next =
				last === undefined || start + 100 >= rows.length
					? null
					: { ownerPersonId: last.ownerPersonId, approvalId: last.approvalId };
			return { kind: 'answer', body: { result: 'page', approvals, next } };
		},
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const first = await listMyMachineSessionApprovals(link);
	if (first.kind !== 'loaded' || !first.hasMore) throw new Error('Expected another page');
	expect(first.approvals).toHaveLength(1000);
	expect(first.nextCursor?.approvalId).toBe(rows[999]?.approvalId);
	expect(await listMyMachineSessionApprovals(link, undefined, { after: first.nextCursor })).toEqual(
		{
			kind: 'loaded',
			approvals: rows.slice(1000),
			hasMore: false,
			nextCursor: null,
		},
	);
	expect(central.sent).toHaveLength(12);
});

it.each([
	[
		{ result: 'approval', approval: admissionApproval },
		{ kind: 'approval', approval: admissionApproval },
	],
	[{ result: 'approval', approval: createSessionApproval }, { kind: 'unavailable' }],
	[{ result: 'decided', approval: approvedAdmission }, { kind: 'unavailable' }],
	[{ result: 'refused', reason: { kind: 'approvalNotFound' } }, { kind: 'not-found' }],
	[
		{ result: 'refused', reason: { kind: 'notMachineOwner' } },
		{ kind: 'refused', reason: 'notMachineOwner' },
	],
])('reads only the requested session approval in one call %#', async (body, expected) => {
	const central = scriptedCentral({ reply: () => ({ kind: 'answer', body }) });
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const input = { approvalId: admissionApproval.approvalId };
	expect(await readSessionApproval(link, input)).toStrictEqual(expected);
	expect(central.sent).toEqual([
		{
			link: 1,
			call: 'personSessionApproval',
			body: { operation: 'readSessionApproval', ...input },
		},
	]);
});

it.each([
	['notPermitted', { kind: 'refused', reason: 'notPermitted' }],
	['centralFault', { kind: 'unavailable' }],
] as const)('handles link refusal %s without retrying a direct read', async (kind, expected) => {
	const central = scriptedCentral({ reply: () => ({ kind: 'refuse', reason: { kind } }) });
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	expect(
		await readSessionApproval(link, { approvalId: admissionApproval.approvalId }),
	).toStrictEqual(expected);
	expect(central.sent).toHaveLength(1);
});
it('rejects a stalled continuation even with a nonempty page', async () => {
	const after = {
		ownerPersonId: admissionApproval.ownerPersonId,
		approvalId: admissionApproval.approvalId,
	};
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [createSessionApproval], next: after },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	expect(
		await listMyMachineSessionApprovals(link, undefined, {
			after,
			maxPages: 1,
		}),
	).toEqual({ kind: 'unavailable' });
	expect(central.sent).toHaveLength(1);
});

it.each([false, true])(
	'retries the exact decision once on a renewed link only after confirmation (%s)',
	async (confirmed) => {
		const central = scriptedCentral({
			reply: ({ link }) => ({
				kind: 'answer',
				body:
					link === 1
						? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
						: { result: 'decided', approval: approvedAdmission },
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const confirm = vi.fn(async (): Promise<boolean> => confirmed);
		const input = {
			operationId: sessionApprovalOperationId,
			approvalId: approvedAdmission.approvalId,
			decision: 'approve',
		} satisfies Parameters<typeof decideSessionApproval>[1];
		expect(await decideSessionApproval(link, input, confirm)).toEqual(
			confirmed ? { kind: 'decided', approval: approvedAdmission } : { kind: 'not-confirmed' },
		);
		expect(confirm).toHaveBeenCalledOnce();
		expect(central.sent).toEqual(
			(confirmed ? [1, 2] : [1]).map((number) => ({
				link: number,
				call: 'personSessionApproval',
				body: { operation: 'decideSessionApproval', ...input },
			})),
		);
		expect(central.linksClosed).toEqual(confirmed ? [1] : []);
	},
);

it('sends the same withdrawal ID when its caller retries after a lost reply', async () => {
	const approvalId = admissionApproval.approvalId;
	const central = scriptedCentral({
		reply: ({ link }) =>
			link === 1
				? { kind: 'close', code: 4104 }
				: { kind: 'answer', body: { result: 'withdrawn', approvalId } },
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const input = { operationId: sessionApprovalOperationId, approvalId };
	expect(await withdrawSessionApproval(link, input)).toEqual({ kind: 'unavailable' });
	expect(await withdrawSessionApproval(link, input)).toEqual({ kind: 'withdrawn', approvalId });
	expect(central.sent).toEqual(
		[1, 2].map((number) => ({
			link: number,
			call: 'personSessionApproval',
			body: { operation: 'withdrawSessionApproval', ...input },
		})),
	);
});
