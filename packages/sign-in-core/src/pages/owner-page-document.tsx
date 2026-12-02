import { ownerPageScript } from '#sign-in-core/better-auth/owner-page-script';
import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import { ownerPageTitle, type OwnerPageProps } from '#sign-in-core/pages/owner-page';
import { pageDocument } from '#sign-in-core/pages/page-document';

export function renderOwnerPage(props: OwnerPageProps & { readonly nonce: PageNonce }): Response {
	const { nonce, ...pageProps } = props;
	const callback = new URL('/owner-ready', props.configuration.issuer);
	if (props.resume !== null) callback.searchParams.set('authorize', props.resume);
	if (props.deviceUserCode !== undefined) callback.searchParams.set('device', props.deviceUserCode);
	const continueLocation = callback.pathname + callback.search;

	const state = !props.ready
		? ({
				kind: 'sign-in',
				siteKey: props.configuration.turnstile.siteKey,
				callback: callback.toString(),
				continueLocation,
				...(props.resumeProfile === undefined ? {} : { resumeProfile: props.resumeProfile }),
			} as const)
		: ({
				kind: 'owner-ready',
				callback: callback.toString(),
				continueLocation,
				resume: props.resume,
				...(props.resumeProfile === undefined ? {} : { resumeProfile: props.resumeProfile }),
				...(props.deviceUserCode === undefined ? {} : { deviceUserCode: props.deviceUserCode }),
				createOrganization: props.createOrganization === true,
				noOrganization: props.noOrganization === true,
				showNavigationLink: props.showNavigationLink === true,
				showOrganizationAdmin: props.showOrganizationAdmin === true,
				showPeopleLink: props.showPeopleLink === true,
				showMachinesLink: props.showMachinesLink === true,
				...(props.organizationSetup === undefined
					? {}
					: { organizationSetup: props.organizationSetup }),
				factorPage: props.factorPage ?? 'hidden',
				memberships: props.memberships ?? [],
				selectionRequired: props.selectionRequired === true,
				activeOrganizationId: props.activeOrganizationId ?? null,
			} as const);

	const document = pageDocument({
		title: ownerPageTitle(pageProps),
		state,
		nonce,
		// Turnstile gates only the sign-in page; signed-in pages load no third party.
		challenge: props.ready ? 'none' : 'turnstile',
		scripts:
			ownerPageScript({
				ready: props.ready,
				callback: callback.toString(),
				resume: props.resume,
				profile: props.resumeProfile,
			}) +
			(props.ready
				? ''
				: '<script id="sign-in-turnstile-script" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onSignInTurnstileReady&amp;render=explicit" async defer></script>'),
	});
	return new Response(document.html, { headers: document.headers });
}
