/**
 * The one sign-in continuation a factor or setup step carries back to `/owner-ready`. The handler
 * refuses any two together, so at most one is set: a native CLI authorization, a machine login's
 * `device=` code, or a D118 `approval=` request.
 */
function continuationSearch(
	resume: string | null,
	deviceUserCode: string | undefined,
	approvalRequestId: string | undefined,
): string {
	if (resume !== null) return `?authorize=${encodeURIComponent(resume)}`;
	if (deviceUserCode !== undefined) return `?device=${encodeURIComponent(deviceUserCode)}`;
	return approvalRequestId === undefined
		? ''
		: `?approval=${encodeURIComponent(approvalRequestId)}`;
}

export function factorAction(path: string, resume: string | null, deviceUserCode?: string): string {
	return `/api/auth/two-factor/${path}${continuationSearch(resume, deviceUserCode, undefined)}`;
}

export function ownerReadyLocation(
	resume: string | null,
	deviceUserCode?: string,
	approvalRequestId?: string,
): string {
	return `/owner-ready${continuationSearch(resume, deviceUserCode, approvalRequestId)}`;
}
