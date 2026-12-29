import type { DeviceApprovalPageState } from '#sign-in-core/contracts/device-approval-state';
import { deviceContinuationSignInLocation } from '#sign-in-core/contracts/device-continuation';
import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { pageDocument } from '#sign-in-core/pages/page-document';

export function renderDeviceApprovalPage(props: {
	readonly nonce: PageNonce;
	/** The island lists workspaces over central's `/ws/web`, so the CSP names central (C3). */
	readonly centralWebSocketOrigin: string;
	readonly navigation: SignedInNavigationState;
	readonly device: DeviceApprovalPageState;
	readonly appOrigin?: string;
}): Response {
	const { nonce, navigation, device } = props;
	const document = pageDocument({
		title:
			device.kind === 'enter' && device.canApproveMachines === false
				? 'Approve a sign-in'
				: 'Approve a machine login',
		state: {
			kind: 'device-approval',
			navigation,
			device,
			...(props.appOrigin === undefined ? {} : { appOrigin: props.appOrigin }),
		},
		nonce,
		centralWebSocketOrigin: props.centralWebSocketOrigin,
		challenge: 'none',
	});
	return new Response(document.html, { headers: document.headers });
}

export function renderDeviceApprovalSignIn(props: {
	readonly nonce: PageNonce;
	readonly userCode: string | null;
}): Response {
	const document = pageDocument({
		title: props.userCode === null ? 'Approve a sign-in' : 'Approve a machine login',
		state: {
			kind: 'device-sign-in',
			purpose: props.userCode === null ? 'enter-code' : 'machine-login',
			signInLocation: deviceContinuationSignInLocation(props.userCode),
		},
		nonce: props.nonce,
		challenge: 'none',
	});
	return new Response(document.html, { headers: document.headers });
}
