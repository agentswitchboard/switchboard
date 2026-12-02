import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import { pageDocument } from '#sign-in-core/pages/page-document';

/** Provider and Better Auth error codes are short slugs; anything else is not echoed as a code. */
const displayableErrorCodePattern = /^[a-z0-9_-]{1,64}$/i;

/** The `?error=` value is attacker-chosen; only a slug-shaped code is passed to the client SPA. */
export function displayableErrorCode(raw: string | null): string | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	return displayableErrorCodePattern.test(trimmed) ? trimmed : null;
}

/** Friendly HTML error page for Better Auth's `/api/auth/error` redirect target. */
export function renderAuthErrorPage(props: {
	readonly nonce: PageNonce;
	readonly error: string | null;
}): Response {
	const errorCode = displayableErrorCode(props.error);
	const document = pageDocument({
		title: 'Sign-in error',
		state: { kind: 'auth-error', errorCode },
		nonce: props.nonce,
		challenge: 'none',
	});
	return new Response(document.html, { status: 200, headers: document.headers });
}

/** Clean page for `/consent` when reached directly; all Switchboard clients skip consent. */
export function renderConsentPage(props: {
	readonly nonce: PageNonce;
	readonly showOrganizationAdmin: boolean;
	readonly showPeopleLink: boolean;
	readonly showMachinesLink: boolean;
	readonly hasActiveOrganization: boolean;
}): Response {
	const document = pageDocument({
		title: 'Authorization consent',
		state: {
			kind: 'consent-notice',
			hasActiveOrganization: props.hasActiveOrganization,
			showOrganizationAdmin: props.showOrganizationAdmin,
			showPeopleLink: props.showPeopleLink,
			showMachinesLink: props.showMachinesLink,
		},
		nonce: props.nonce,
		challenge: 'none',
	});
	return new Response(document.html, { status: 200, headers: document.headers });
}
