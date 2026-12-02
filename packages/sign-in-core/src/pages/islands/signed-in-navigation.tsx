/** @jsxImportSource react */
import { ApprovalsHomeView } from '@agent-collaboration/switchboard-auth-ui';
import {
	Alert,
	AlertDescription,
	SwitchboardShell,
	toast,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import * as React from 'react';

import {
	signOutFailureMessage,
	switchboardSignOutPath,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
	type PasskeyMutationResult,
} from '#sign-in-core/pages/islands/live-security-view';
import {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from '#sign-in-core/pages/islands/person-organization-choice';

export { LiveSecurityView, type PasskeyManagementPorts, type PasskeyMutationResult };

function routeForPage(page: SignedInNavigationState['page']): SwitchboardDestination {
	switch (page) {
		case '/approvals':
		case '/device':
			return 'approvals';
		case '/organization-admin':
			return 'workspaces';
		case '/people':
			return 'people';
		case '/me':
			return 'security';
		default:
			return page satisfies never;
	}
}

const LIVE_ROUTE_HREFS: Readonly<Partial<Record<SwitchboardDestination, string>>> = {
	approvals: '/approvals',
	workspaces: '/organization-admin',
	people: '/people',
	security: '/me',
};

export function LiveSwitchboardShell(props: {
	readonly navigation: SignedInNavigationState;
	readonly children: React.ReactNode;
}): React.ReactElement {
	const { navigation } = props;
	const [status] = React.useState((): string =>
		takeOrganizationSwitchRefusal(browserSessionStorage()) ? organizationSwitchRefusedWords : '',
	);
	const [signOutError, setSignOutError] = React.useState<string | null>(null);
	const switchingRef = React.useRef(false);
	const signOutPendingRef = React.useRef(false);

	React.useEffect(() => {
		function revalidate(event: PageTransitionEvent): void {
			if (event.persisted) location.reload();
		}
		window.addEventListener('pageshow', revalidate);
		return (): void => window.removeEventListener('pageshow', revalidate);
	}, []);

	const visibleRoutes: SwitchboardDestination[] = ['approvals'];
	if (navigation.showOrganizationAdmin) visibleRoutes.push('workspaces');
	if (navigation.destinations.includes('/people')) visibleRoutes.push('people');
	if (navigation.destinations.includes('/me')) visibleRoutes.push('security');

	function handleSelectOrganization(organizationId: string): void {
		if (switchingRef.current || organizationId === navigation.activeOrganization.organizationId) {
			return;
		}
		switchingRef.current = true;
		void switchPersonOrganization(organizationId, {
			setActive: setActivePersonOrganization,
			replace: (): void => location.assign('/approvals'),
			showRefusal: (): void => rememberOrganizationSwitchRefusal(browserSessionStorage()),
		});
	}

	function handleSignOut(): void {
		if (signOutPendingRef.current) return;
		signOutPendingRef.current = true;
		setSignOutError(null);
		void fetch(switchboardSignOutPath, { method: 'POST', redirect: 'manual' })
			.then((response): void => {
				if (response.type !== 'opaqueredirect') throw new Error(signOutFailureMessage);
				location.replace('/sign-in');
			})
			.catch((): void => {
				signOutPendingRef.current = false;
				setSignOutError(signOutFailureMessage);
				toast.error(signOutFailureMessage);
			});
	}

	const accountEmail = navigation.accountEmail ?? '';
	const accountName = accountEmail.includes('@')
		? (accountEmail.split('@')[0] ?? 'Account')
		: 'Account';
	const bannerText = status.length > 0 ? status : (signOutError ?? '');

	return (
		<SwitchboardShell
			organizationName={navigation.activeOrganization.organizationName}
			activeRoute={routeForPage(navigation.page)}
			visibleRoutes={visibleRoutes}
			routeHrefs={LIVE_ROUTE_HREFS}
			pendingApprovalCount={navigation.pendingDevices?.length ?? 0}
			account={{
				name: accountName,
				email: accountEmail,
				roleLabel: navigation.activeOrganization.role === 'owner' ? 'Owner' : 'Member',
			}}
			organizations={navigation.choices.map((choice) => ({
				id: choice.organizationId,
				name: choice.organizationName,
				roleLabel: choice.role === 'owner' ? 'Owner' : 'Member',
			}))}
			activeOrganizationId={navigation.activeOrganization.organizationId}
			onSelectOrganization={handleSelectOrganization}
			onSelectRoute={(route): void => {
				const href = LIVE_ROUTE_HREFS[route];
				if (href !== undefined) location.assign(href);
			}}
			onSignOut={handleSignOut}
			banner={
				<div id="status" role="status" aria-live="polite" className="empty:hidden">
					{bannerText.length > 0 ? (
						<Alert variant="destructive">
							<AlertDescription>{bannerText}</AlertDescription>
						</Alert>
					) : null}
				</div>
			}
		>
			{props.children}
		</SwitchboardShell>
	);
}

export function SignedInNavigation(props: {
	readonly navigation: SignedInNavigationState;
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly people: React.ReactNode;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
}): React.ReactElement {
	const { navigation } = props;
	return (
		<LiveSwitchboardShell navigation={navigation}>
			{navigation.page === '/approvals' ? (
				<ApprovalsHomeView
					organizationName={navigation.activeOrganization.organizationName}
					canApproveMachines={navigation.showMachines === true}
					pendingLogins={navigation.pendingDevices ?? []}
				/>
			) : navigation.page === '/me' ? (
				<LiveSecurityView
					passkeyPorts={props.passkeyPorts}
					linkedAccountsPorts={props.linkedAccountsPorts}
				/>
			) : (
				props.people
			)}
		</LiveSwitchboardShell>
	);
}
