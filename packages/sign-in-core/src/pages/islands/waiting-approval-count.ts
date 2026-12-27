/**
 * What the shell knows about approvals waiting on the person. `incomplete` marks a list that has
 * not answered or holds more pages, so the count is a lower bound.
 */
export type WaitingApprovalCount =
	| { readonly kind: 'unknown' }
	| { readonly kind: 'counted'; readonly count: number; readonly incomplete: boolean };

export function sameWaitingApprovalCount(
	left: WaitingApprovalCount,
	right: WaitingApprovalCount,
): boolean {
	if (left.kind === 'unknown' || right.kind === 'unknown') return left.kind === right.kind;
	return left.count === right.count && left.incomplete === right.incomplete;
}
