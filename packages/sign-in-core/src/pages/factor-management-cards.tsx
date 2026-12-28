import {
	deviceContinuationSearch,
	type DeviceReturnToPath,
} from '#sign-in-core/contracts/device-continuation';

/**
 * The one sign-in continuation a factor or setup step carries back to `/owner-ready`. The handler
 * refuses any two together, so at most one is set: a native CLI authorization, a machine login's
 * `device=` code, a bare `returnTo=/device`, or a D118 `approval=` request.
 */
function continuationSearch(
	resume: string | null,
	deviceUserCode: string | undefined,
	approvalRequestId: string | undefined,
	deviceReturnTo: DeviceReturnToPath | undefined,
): string {
	if (resume !== null) return `?authorize=${encodeURIComponent(resume)}`;
	if (deviceUserCode !== undefined)
		return deviceContinuationSearch({ kind: 'code', userCode: deviceUserCode });
	if (deviceReturnTo !== undefined) return deviceContinuationSearch({ kind: 'enter' });
	return approvalRequestId === undefined
		? ''
		: `?approval=${encodeURIComponent(approvalRequestId)}`;
}

export function factorAction(
	path: string,
	resume: string | null,
	deviceUserCode?: string,
	deviceReturnTo?: DeviceReturnToPath,
): string {
	return `/api/auth/two-factor/${path}${continuationSearch(resume, deviceUserCode, undefined, deviceReturnTo)}`;
}

export function ownerReadyLocation(
	resume: string | null,
	deviceUserCode?: string,
	approvalRequestId?: string,
	deviceReturnTo?: DeviceReturnToPath,
): string {
	return `/owner-ready${continuationSearch(resume, deviceUserCode, approvalRequestId, deviceReturnTo)}`;
}
