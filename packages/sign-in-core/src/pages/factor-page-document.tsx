import type { FactorPageState } from '#sign-in-core/better-auth/factor-enrollment-page';
import type { OwnerAuthorizationProfile } from '#sign-in-core/better-auth/minimal-owner-pages';
import type { DeviceReturnToPath } from '#sign-in-core/contracts/device-continuation';
import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import type { Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import { factorAction } from '#sign-in-core/pages/factor-management-cards';
import {
	factorResponseTitle,
	ownerReadyLocation,
	type FactorPageContent,
} from '#sign-in-core/pages/factor-page';
import { escapeHtml, pageDocument } from '#sign-in-core/pages/page-document';

/**
 * Pure non-secret static control marker string for unit tests verifying that factor controls
 * never leak setup secrets and carry the validated continuation action URL.
 */
export function renderFactorControls(state: FactorPageState, resume: string | null): string {
	if (state === 'hidden') return '';
	if (state === 'enroll-app') {
		return `<form data-factor-form method="post" action="${escapeHtml(factorAction('enable', resume))}"><input type="hidden" name="method" value="totp" /></form>`;
	}
	if (state === 'confirm') {
		return `<form data-factor-form method="post" action="${escapeHtml(factorAction('verify-totp', resume))}"></form>`;
	}
	return `<form data-factor-form method="post" action="${escapeHtml(factorAction('generate-backup-codes', resume))}"></form>`;
}

export function renderFactorPage(props: {
	readonly content: FactorPageContent;
	readonly resume: string | null;
	readonly resumeProfile?: OwnerAuthorizationProfile | undefined;
	readonly deviceUserCode?: string | undefined;
	readonly deviceReturnTo?: DeviceReturnToPath | undefined;
	readonly approvalRequestId?: Uuid7 | undefined;
	readonly headers: Headers;
	readonly status: number;
	readonly nonce: PageNonce;
}): Response {
	const targetOwnerReady = ownerReadyLocation(
		props.resume,
		props.deviceUserCode,
		props.approvalRequestId,
		props.deviceReturnTo,
	);
	const profilePart =
		props.resumeProfile === undefined ? {} : { resumeProfile: props.resumeProfile };

	const state = (() => {
		switch (props.content.kind) {
			case 'enrollment':
				return {
					kind: 'factor-enrollment' as const,
					totpURI: props.content.totpURI,
					secret: props.content.secret,
					backupCodes: [...props.content.backupCodes],
					ownerReadyLocation: targetOwnerReady,
					resume: props.resume,
					...profilePart,
					...(props.deviceUserCode === undefined ? {} : { deviceUserCode: props.deviceUserCode }),
					...(props.deviceReturnTo === undefined ? {} : { deviceReturnTo: props.deviceReturnTo }),
					...(props.approvalRequestId === undefined
						? {}
						: { approvalRequestId: props.approvalRequestId }),
				};
			case 'recovery-codes':
				return {
					kind: 'recovery-codes' as const,
					codes: [...props.content.backupCodes],
					ownerReadyLocation: targetOwnerReady,
					...profilePart,
				};
			case 'refused':
			case 'limited':
				return {
					kind: 'factor-refusal' as const,
					reason: props.content.kind,
					ownerReadyLocation: targetOwnerReady,
					...profilePart,
				};
			default:
				return props.content satisfies never;
		}
	})();

	const document = pageDocument({
		title: factorResponseTitle(props.content),
		state,
		challenge: 'none',
		headers: props.headers,
		nonce: props.nonce,
	});
	return new Response(document.html, { status: props.status, headers: document.headers });
}
