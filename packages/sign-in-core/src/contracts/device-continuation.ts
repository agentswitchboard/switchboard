import { parseDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';

/** The one path a `returnTo` may name: the page where a person types a terminal's code. */
export const deviceReturnToPath = '/device' as const;
export type DeviceReturnToPath = typeof deviceReturnToPath;

/** A sign-in or factor request's way back to `/device`, read before any session or effect. */
export type DeviceContinuation =
	| { readonly kind: 'absent' }
	/** `?returnTo=/device`: back to typing a code. */
	| { readonly kind: 'enter' }
	/** `?device=<code>`: back to reviewing one machine login. */
	| { readonly kind: 'code'; readonly userCode: string }
	| { readonly kind: 'refused' };

type AcceptedDeviceContinuation = Exclude<DeviceContinuation, { readonly kind: 'refused' }>;
type PresentDeviceContinuation = Exclude<AcceptedDeviceContinuation, { readonly kind: 'absent' }>;

/**
 * Exactly one `returnTo` that is literally `/device`, or exactly one machine `device` code, never
 * beside each other or another continuation. A person's CLI sign-in needs only the bare page, so
 * `returnTo` works without machine login; a machine code does not.
 */
export function readDeviceContinuation(
	url: URL,
	options: { readonly machineLoginEnabled: boolean },
): DeviceContinuation {
	const devices = url.searchParams.getAll('device');
	const returnTos = url.searchParams.getAll('returnTo');
	if (devices.length === 0 && returnTos.length === 0) return { kind: 'absent' };
	if (
		devices.length + returnTos.length !== 1 ||
		url.searchParams.has('approval') ||
		url.searchParams.has('authorize') ||
		url.searchParams.has('client_id')
	)
		return { kind: 'refused' };
	if (returnTos.length === 1)
		return returnTos[0] === deviceReturnToPath ? { kind: 'enter' } : { kind: 'refused' };
	const userCode = options.machineLoginEnabled ? parseDeviceUserCode(devices[0]) : null;
	return userCode === null ? { kind: 'refused' } : { kind: 'code', userCode };
}

/** The query that carries the continuation to the next sign-in step. */
export function deviceContinuationSearch(continuation: AcceptedDeviceContinuation): string {
	switch (continuation.kind) {
		case 'absent':
			return '';
		case 'enter':
			return `?returnTo=${encodeURIComponent(deviceReturnToPath)}`;
		case 'code':
			return `?device=${encodeURIComponent(continuation.userCode)}`;
		default:
			return continuation satisfies never;
	}
}

/** The continuation as the optional page properties that carry it; at most one is set. */
export function deviceContinuationPageProps(continuation: AcceptedDeviceContinuation): {
	readonly deviceUserCode?: string;
	readonly deviceReturnTo?: DeviceReturnToPath;
} {
	switch (continuation.kind) {
		case 'absent':
			return {};
		case 'enter':
			return { deviceReturnTo: deviceReturnToPath };
		case 'code':
			return { deviceUserCode: continuation.userCode };
		default:
			return continuation satisfies never;
	}
}

/** Where `/device` sends a signed-out person: a machine code to review, or the bare page. */
export function deviceContinuationSignInLocation(userCode: string | null): string {
	return `/sign-in${deviceContinuationSearch(
		userCode === null ? { kind: 'enter' } : { kind: 'code', userCode },
	)}`;
}

/** Setup with the continuation kept, for an account without an active organization. */
export function deviceContinuationOwnerReadyLocation(
	continuation: PresentDeviceContinuation,
): string {
	return `/owner-ready${deviceContinuationSearch(continuation)}`;
}

/** The `/device` page the continuation returns to once an organization is active. */
export function deviceContinuationLandingPath(continuation: PresentDeviceContinuation): string {
	switch (continuation.kind) {
		case 'enter':
			return deviceReturnToPath;
		case 'code':
			return `${deviceReturnToPath}?user_code=${encodeURIComponent(continuation.userCode)}`;
		default:
			return continuation satisfies never;
	}
}
