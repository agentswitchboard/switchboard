/** @jsxImportSource react */
import {
	AuthErrorView,
	ConsentNoticeView,
	DeviceSignInView,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import type { ReactElement } from 'react';

import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

type AuthErrorState = Extract<SignInIslandState, { readonly kind: 'auth-error' }>;
type ConsentNoticeState = Extract<SignInIslandState, { readonly kind: 'consent-notice' }>;
type DeviceSignInState = Extract<SignInIslandState, { readonly kind: 'device-sign-in' }>;

export function DeviceSignInRouteView(props: { readonly state: DeviceSignInState }): ReactElement {
	return (
		<DeviceSignInView purpose={props.state.purpose} signInLocation={props.state.signInLocation} />
	);
}

interface AuthErrorCopy {
	readonly heading: string;
	readonly description: string;
	readonly steps: readonly string[];
	readonly commandLineRetry: boolean;
}

function describeAuthError(errorCode: string | null): AuthErrorCopy {
	const generic: AuthErrorCopy = {
		heading: "Sign-in couldn't be completed",
		description: 'Something went wrong while signing you in.',
		steps: ['Start again from the sign-in page.'],
		commandLineRetry: true,
	};
	if (errorCode === null) return generic;
	switch (errorCode) {
		case 'not-allowed':
		case 'access_denied':
		case 'signup_disabled':
			return {
				heading: "Sign-in wasn't allowed",
				description:
					"This account isn't authorized to sign in to Switchboard. Check that you picked the invited Google or GitHub account, or ask an organization owner for an invitation.",
				steps: [
					'Sign in again with the account your invitation was sent to, and pick that account when your browser asks.',
				],
				commandLineRetry: true,
			};
		case 'account_not_linked':
			return {
				heading: "This login method isn't linked",
				description:
					'Your Switchboard account was set up with a different provider, and this one is not linked to it yet.',
				steps: [
					'Sign in with the provider you used first.',
					'Then link this provider under Security → Linked accounts, and it will work next time.',
				],
				commandLineRetry: false,
			};
		case 'state_mismatch':
		case 'state_not_found':
		case 'invalid_code':
			return {
				heading: 'Sign-in link expired',
				description:
					'That sign-in link expired, was already used, or was opened in a different browser session from the one that started it.',
				steps: ['Start again from the sign-in page in this browser.'],
				commandLineRetry: true,
			};
		case 'unable_to_get_user_info':
		case 'unable_to_create_user':
			return {
				heading: 'Sign-in failed',
				description: "We couldn't finish verifying that sign-in attempt with your provider.",
				steps: ['Start again from the sign-in page.'],
				commandLineRetry: true,
			};
		default:
			return generic;
	}
}

export function AuthErrorRouteView(props: { readonly state: AuthErrorState }): ReactElement {
	const copy = describeAuthError(props.state.errorCode);
	return (
		<AuthErrorView
			heading={copy.heading}
			description={copy.description}
			errorCode={props.state.errorCode}
			steps={copy.steps}
			commandLineRetryCommand={copy.commandLineRetry ? 'codex-router central login' : null}
			backHref="/sign-in"
			backLabel="Back to Sign in"
		/>
	);
}

export function ConsentNoticeRouteView(props: {
	readonly state: ConsentNoticeState;
}): ReactElement {
	const { state } = props;
	const links = state.hasActiveOrganization
		? [
				{ label: 'Approvals', href: '/approvals', primary: true },
				...(state.showOrganizationAdmin
					? [{ label: 'Workspaces', href: '/organization-admin' }]
					: []),
				...(state.showPeopleLink ? [{ label: 'People', href: '/people' }] : []),
				...(state.showMachinesLink ? [{ label: 'Approve Device', href: '/device' }] : []),
				{ label: 'Security', href: '/me' },
			]
		: [{ label: 'Continue account setup', href: '/owner-ready', primary: true }];

	return <ConsentNoticeView links={links} />;
}
