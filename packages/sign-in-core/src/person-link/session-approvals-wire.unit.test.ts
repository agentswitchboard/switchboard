import { describe, expect, it } from 'vitest';

import {
	encodePersonLinkCall,
	decodePersonLinkReply,
} from '#sign-in-core/person-link/person-link-calls';
import {
	admissionApproval,
	approvedAdmission,
	createSessionApproval,
	elevateSessionApproval,
	sessionApprovalOperationId,
	sessionWorkspaceId,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';
import {
	personSessionApprovalOpSchema,
	personSessionApprovalReplySchema,
	sessionActionApprovalRecordSchema,
} from '#sign-in-core/person-link/session-approvals-wire';

describe('personSessionApproval wire', () => {
	const cursor = {
		ownerPersonId: admissionApproval.ownerPersonId,
		approvalId: admissionApproval.approvalId,
	};
	const list = {
		operation: 'listMyMachineSessionApprovals',
		workspaceId: null,
		kind: 'sessionFullAccess',
		after: cursor,
		limit: 25,
	};

	it('registers the exact call name for all four operations and validates correlated replies', () => {
		const operations = [
			personSessionApprovalOpSchema.parse(list),
			personSessionApprovalOpSchema.parse({
				operation: 'readSessionApproval',
				approvalId: cursor.approvalId,
			}),
			personSessionApprovalOpSchema.parse({
				operation: 'decideSessionApproval',
				operationId: sessionApprovalOperationId,
				approvalId: cursor.approvalId,
				decision: 'decline',
			}),
			personSessionApprovalOpSchema.parse({
				operation: 'withdrawSessionApproval',
				operationId: sessionApprovalOperationId,
				approvalId: cursor.approvalId,
			}),
		];
		for (const body of operations) {
			expect(
				JSON.parse(
					encodePersonLinkCall({
						call: 'personSessionApproval',
						organizationId: sessionWorkspaceId,
						correlationId: sessionApprovalOperationId,
						body,
					}),
				),
			).toEqual({
				kind: 'callCentral',
				correlationId: sessionApprovalOperationId,
				request: { call: 'personSessionApproval', envelope: { target: sessionWorkspaceId, body } },
			});
		}

		const replies = [
			{
				result: 'page',
				approvals: [admissionApproval, createSessionApproval, elevateSessionApproval],
				next: cursor,
			},
			{ result: 'approval', approval: admissionApproval },
			{ result: 'decided', approval: approvedAdmission },
			{ result: 'withdrawn', approvalId: cursor.approvalId },
			{ result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
			{ result: 'refused', reason: { kind: 'notMachineOwner' } },
		];
		for (const answer of replies) {
			expect(
				decodePersonLinkReply({
					call: 'personSessionApproval',
					organizationId: sessionWorkspaceId,
					correlationId: sessionApprovalOperationId,
					text: JSON.stringify({
						kind: 'centralCallReply',
						correlationId: sessionApprovalOperationId,
						result: {
							kind: 'answered',
							reply: {
								call: 'personSessionApproval',
								envelope: { target: sessionWorkspaceId, body: answer },
							},
						},
					}),
				}),
			).toEqual({ kind: 'answered', answer });
		}
	});

	it.each([
		{ ...list, limit: 101 },
		{ ...list, workspaceId: sessionWorkspaceId.toUpperCase() },
		{ ...list, after: { ...cursor, offset: 1 } },
		{ ...list, after: undefined },
		{ ...list, kind: 'session_full_access' },
		{ operation: 'readSessionApproval', approvalId: '01890f2e-7b4c-4cc0-98c4-0000000000d1' },
		{ operation: 'readSessionApproval', approvalId: cursor.approvalId.toUpperCase() },
		{ operation: 'readSessionApproval' },
		{ operation: 'readSessionApproval', approvalId: cursor.approvalId, extra: 1 },
	])('rejects malformed session approval operation %#', (input) => {
		expect(personSessionApprovalOpSchema.safeParse(input).success).toBe(false);
	});

	it.each([
		{ ...admissionApproval, workspaceName: undefined },
		{ ...admissionApproval, workspaceName: '' },
		{ ...admissionApproval, subject: { ...admissionApproval.subject, harness: 'claude-code' } },
		{
			...admissionApproval,
			subject: { ...admissionApproval.subject, agentSessionId: 'é'.repeat(2049) },
		},
		{ ...admissionApproval, expiresAt: '2026-11-23' },
		{ ...admissionApproval, consumedAt: approvedAdmission.consumedAt },
		{ ...approvedAdmission, resolutionReason: 'managerDeclined' },
		{ ...approvedAdmission, decidedByPersonId: null },
		{ ...createSessionApproval, subject: { ...createSessionApproval.subject, note: '\u0000' } },
		{
			...createSessionApproval,
			subject: {
				...createSessionApproval.subject,
				target: { ...createSessionApproval.subject.target, endpointId: 'é'.repeat(65) },
			},
		},
		{
			...elevateSessionApproval,
			subject: {
				...elevateSessionApproval.subject,
				target: { ...elevateSessionApproval.subject.target, endpointId: 'unexpected' },
			},
		},
	])('rejects malformed record %#', (record) => {
		expect(sessionActionApprovalRecordSchema.safeParse(record).success).toBe(false);
	});

	it('accepts Central’s superseded state and rejects unknown or open refusals', () => {
		expect(
			sessionActionApprovalRecordSchema.safeParse({
				...admissionApproval,
				state: 'superseded',
				resolutionReason: 'workspaceArchived',
				decidedAt: approvedAdmission.decidedAt,
			}).success,
		).toBe(true);
		expect(
			personSessionApprovalReplySchema.safeParse({
				result: 'refused',
				reason: { kind: 'notMember', extra: true },
			}).success,
		).toBe(false);
		expect(
			personSessionApprovalReplySchema.safeParse({
				result: 'refused',
				reason: { kind: 'secondFactorRequired', withinSeconds: 0 },
			}).success,
		).toBe(false);
		expect(
			personSessionApprovalReplySchema.safeParse({ result: 'refused', reason: { kind: 'other' } })
				.success,
		).toBe(false);
	});
});
