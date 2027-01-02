import { formatShortId } from '../../admin/format-short-id';
import type { ApprovalRequestRecord, DecidedByLease } from '../approval-schema';
import { autoApproved } from '../approval-status-presentation';

export function passScope(kind: DecidedByLease['targetKind']): string {
	return kind === 'topSession' ? 'Session pass' : 'Workspace pass';
}

export function passAttribution(request: ApprovalRequestRecord): string | undefined {
	if (
		request.status !== 'decided' ||
		(request.kind !== 'providerApproval' && request.kind !== 'providerToolRequest') ||
		!request.decidedByLease
	)
		return undefined;
	return [
		autoApproved.label,
		passScope(request.decidedByLease.targetKind),
		formatShortId(request.decidedByLease.approvalGrantLeaseId),
	].join(' · ');
}
