import {
	personLinkCalls,
	type WireApprovalLeaseView,
	type GrantApprovalLeaseReply,
	type RevokeApprovalLeaseReply,
	type ListApprovalLeasesReply,
} from '@agent-collaboration/sign-in-core';

type WriteReply = GrantApprovalLeaseReply | RevokeApprovalLeaseReply;
type LeaseCall = 'grantApprovalLease' | 'revokeApprovalLease' | 'listApprovalLeases';
type LeaseResponder = (
	call: LeaseCall,
	body: unknown,
	personId: string,
) => WriteReply | ListApprovalLeasesReply;

/** In-memory receipts for one test organization. The host supplies the clock and caller. */
export function createStandInApprovalLeases(
	now: string,
	initial: readonly WireApprovalLeaseView[] = [],
): LeaseResponder {
	const leases = new Map(initial.map((lease) => [lease.approvalGrantLeaseId, lease]));
	const receipts = new Map<string, { intent: string; answer: WriteReply }>();
	function write(id: string, intent: string, apply: () => WriteReply): WriteReply {
		const receipt = receipts.get(id);
		if (receipt) return receipt.intent === intent ? receipt.answer : { kind: 'operationConflict' };
		const answer = apply();
		receipts.set(id, { intent, answer });
		return answer;
	}
	return (call, body, personId) => {
		switch (call) {
			case 'listApprovalLeases': {
				const { workspaceId, cursor, limit, includeEnded } =
					personLinkCalls.listApprovalLeases.body.parse(body);
				const matching = [...leases.values()].filter(
					(row) =>
						(includeEnded || row.endedAt === null) &&
						(!workspaceId || row.workspaceId === workspaceId),
				);
				const start = matching.findIndex((row) => row.approvalGrantLeaseId === cursor) + 1;
				const items = matching.slice(start, start + limit);
				return {
					kind: 'page',
					items,
					next:
						start + items.length < matching.length
							? (items.at(-1)?.approvalGrantLeaseId ?? null)
							: null,
				};
			}
			case 'grantApprovalLease': {
				const { target, durationPreset, operationId } =
					personLinkCalls.grantApprovalLease.body.parse(body);
				return write(operationId, JSON.stringify([personId, call, target, durationPreset]), () => {
					for (const existing of leases.values()) {
						if (
							existing.endedAt === null &&
							JSON.stringify(existing.target) === JSON.stringify(target)
						)
							return { kind: 'activeLeaseExists', existingLeaseId: existing.approvalGrantLeaseId };
					}
					const hours = { '1h': 1, '8h': 8, '24h': 24 };
					const lease: WireApprovalLeaseView = {
						approvalGrantLeaseId:
							'019a3dce-2000-7000-8001-' + (leases.size + 1).toString(16).padStart(12, '0'),
						workspaceId: target.workspaceId,
						target,
						issuerPersonId: personId,
						durationPreset,
						grantedAt: now,
						hardExpiresAt: new Date(
							Date.parse(now) + hours[durationPreset] * 3600000,
						).toISOString(),
						state: 'active',
						endedAt: null,
						endedReason: null,
						armedRunCount: 1,
					};
					leases.set(lease.approvalGrantLeaseId, lease);
					return { kind: 'granted', lease };
				});
			}
			case 'revokeApprovalLease': {
				const { approvalGrantLeaseId, operationId } =
					personLinkCalls.revokeApprovalLease.body.parse(body);
				return write(operationId, JSON.stringify([personId, call, approvalGrantLeaseId]), () => {
					const current = leases.get(approvalGrantLeaseId);
					if (!current) return { kind: 'notVisible' };
					if (current.endedAt !== null) return { kind: 'alreadyEnded', lease: current };
					const lease: WireApprovalLeaseView = {
						...current,
						state: 'revoked',
						endedAt: now,
						endedReason: 'revokedByPerson',
						armedRunCount: 0,
					};
					leases.set(approvalGrantLeaseId, lease);
					return { kind: 'revoked', lease };
				});
			}
			default:
				return call satisfies never;
		}
	};
}

const leaseFixtureId = (index: number): string =>
	'019a3dce-2000-7000-8001-' + index.toString(16).padStart(12, '0');

/** Central pages in increasing lease ID order, including when newer passes are still active. */
export function orderedLeaseRows(endedCount: number, activeCount: number): WireApprovalLeaseView[] {
	return Array.from({ length: endedCount + activeCount }, (_, index): WireApprovalLeaseView => {
		const ended = index < endedCount;
		const workspaceId = leaseFixtureId(0);
		return {
			approvalGrantLeaseId: leaseFixtureId(index + 1),
			workspaceId,
			target: {
				kind: 'topSession',
				workspaceId,
				sessionId: leaseFixtureId(endedCount + activeCount + index + 1),
			},
			issuerPersonId: 'test-person',
			durationPreset: '1h',
			grantedAt: '2026-11-23T11:30:00Z',
			hardExpiresAt: '2026-11-23T12:30:00Z',
			state: ended ? 'revoked' : 'active',
			endedAt: ended ? '2026-11-23T11:45:00Z' : null,
			endedReason: ended ? 'revokedByPerson' : null,
			armedRunCount: ended ? 0 : 1,
		};
	});
}
