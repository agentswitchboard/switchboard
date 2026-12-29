import { ownerPageScript } from '#sign-in-core/better-auth/owner-page-script';
import { isStagingHostIssuer } from '#sign-in-core/contracts/deployment-configuration';
import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { ownerPageTitle, type OwnerPageProps } from '#sign-in-core/pages/owner-page';
import { pageDocument } from '#sign-in-core/pages/page-document';

export function renderOwnerPage(props: OwnerPageProps & { readonly nonce: PageNonce }): Response {
	const { nonce, ...pageProps } = props;
	const issuer = new URL(props.configuration.issuer);
	const turnstile = props.configuration.turnstile;
	if (turnstile.kind === 'disabled-for-staging' && !isStagingHostIssuer(issuer))
		throw new Error('Turnstile can be disabled only on a staging issuer');
	const callback = new URL('/owner-ready', issuer);
	if (props.resume !== null) callback.searchParams.set('authorize', props.resume);
	if (props.deviceUserCode !== undefined) callback.searchParams.set('device', props.deviceUserCode);
	else if (props.deviceReturnTo !== undefined)
		callback.searchParams.set('returnTo', props.deviceReturnTo);
	if (props.approvalRequestId !== undefined)
		callback.searchParams.set('approval', props.approvalRequestId);
	const continueLocation = callback.pathname + callback.search;
	const showTurnstile = !props.ready && turnstile.kind !== 'disabled-for-staging';

	const state: SignInIslandState = !props.ready
		? {
				kind: 'sign-in',
				turnstile:
					turnstile.kind === 'disabled-for-staging'
						? turnstile
						: { kind: 'widget', siteKey: turnstile.siteKey },
				callback: callback.toString(),
				continueLocation,
				...(props.resumeProfile === undefined ? {} : { resumeProfile: props.resumeProfile }),
			}
		: {
				kind: 'owner-ready',
				callback: callback.toString(),
				continueLocation,
				resume: props.resume,
				...(props.resumeProfile === undefined ? {} : { resumeProfile: props.resumeProfile }),
				...(props.deviceUserCode === undefined ? {} : { deviceUserCode: props.deviceUserCode }),
				...(props.deviceReturnTo === undefined ? {} : { deviceReturnTo: props.deviceReturnTo }),
				...(props.approvalRequestId === undefined
					? {}
					: { approvalRequestId: props.approvalRequestId }),
				createOrganization: props.createOrganization === true,
				noOrganization: props.noOrganization === true,
				showNavigationLink: props.showNavigationLink === true,
				showOrganizationAdmin: props.showOrganizationAdmin === true,
				showPeopleLink: props.showPeopleLink === true,
				showMachinesLink: props.showMachinesLink === true,
				...(props.organizationSetup === undefined
					? {}
					: { organizationSetup: props.organizationSetup }),
				...(props.passkeyOnlyStepUp ? { passkeyOnlyStepUp: true } : {}),
				factorPage: props.factorPage ?? 'hidden',
				...(props.hasEnrolledPasskey === undefined
					? {}
					: { hasEnrolledPasskey: props.hasEnrolledPasskey }),
				memberships: props.memberships ?? [],
				selectionRequired: props.selectionRequired === true,
				activeOrganizationId: props.activeOrganizationId ?? null,
			};

	const document = pageDocument({
		title: ownerPageTitle(pageProps),
		state,
		nonce,
		challenge: showTurnstile ? 'turnstile' : 'none',
		scripts: showTurnstile
			? ownerPageScript({
					ready: props.ready,
					callback: callback.toString(),
					resume: props.resume,
					profile: props.resumeProfile,
				}) +
				'<script id="sign-in-turnstile-script" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onSignInTurnstileReady&amp;render=explicit" async defer></script>'
			: '',
	});
	return new Response(document.html, { headers: document.headers });
}
