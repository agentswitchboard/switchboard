/** @jsxImportSource react */
import {
	ApprovalsHomeView,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type PasskeyListItem,
} from '@agent-collaboration/switchboard-auth-ui';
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
import type { SessionJoinApprovalPort } from '#sign-in-core/pages/islands/focused-approval-panel';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import { LiveApprovalsView } from '#sign-in-core/pages/islands/live-approvals-view';
import { LiveRequestBar } from '#sign-in-core/pages/islands/live-request-bar';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
	type PasskeyMutationResult,
} from '#sign-in-core/pages/islands/live-security-view';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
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
	readonly children?: React.ReactNode;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	readonly onCommitCreateWorkspace?: (input: {
		readonly name: string;
		readonly description: string;
	}) => Promise<void> | void;
	readonly onCommitRemovePasskey?: (passkey: KnownPasskeySummary) => Promise<void> | void;
	/** Central's waiting approvals, counted in the badge beside the pending machine logins. */
	readonly centralWaitingCount?: number;
	/**
	 * The banner's element ID (default `status`). A page whose own content owns `id="status"`
	 * (`/organization-admin`'s `WorkspacesPanel`) names another, so the document has one `#status`.
	 */
	readonly statusElementId?: string;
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
			pendingApprovalCount={
				(navigation.pendingDevices?.length ?? 0) + (props.centralWaitingCount ?? 0)
			}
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
				<div
					id={props.statusElementId ?? 'status'}
					role="status"
					aria-live="polite"
					className="empty:hidden"
				>
					{bannerText.length > 0 ? (
						<Alert variant="destructive">
							<AlertDescription>{bannerText}</AlertDescription>
						</Alert>
					) : null}
				</div>
			}
		>
			<LiveRequestBar
				navigation={navigation}
				{...(props.knownWorkspaces === undefined ? {} : { knownWorkspaces: props.knownWorkspaces })}
				{...(props.knownPasskeys === undefined ? {} : { knownPasskeys: props.knownPasskeys })}
				{...(props.onCommitCreateWorkspace === undefined
					? {}
					: { onCommitCreateWorkspace: props.onCommitCreateWorkspace })}
				{...(props.onCommitRemovePasskey === undefined
					? {}
					: { onCommitRemovePasskey: props.onCommitRemovePasskey })}
			>
				{props.children}
			</LiveRequestBar>
		</SwitchboardShell>
	);
}

export function SignedInNavigation(props: {
	readonly navigation: SignedInNavigationState;
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly people: React.ReactNode;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	/** Central's person link; `/approvals` lists and decides central's approvals over it. */
	readonly personLink?: PersonLinkCallPorts;
	/** Central's durable `session_join` approvals (D118), once migration 0028's transport is wired. */
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}): React.ReactElement {
	const { navigation, passkeyPorts } = props;
	const [loadedPasskeys, setLoadedPasskeys] = React.useState<readonly KnownPasskeySummary[]>([]);
	const [centralWaitingCount, setCentralWaitingCount] = React.useState(0);
	const [passkeyRefreshVersion, setPasskeyRefreshVersion] = React.useState(0);

	const handlePasskeysChanged = React.useCallback((items: readonly PasskeyListItem[]): void => {
		setLoadedPasskeys(
			items.map((item) => ({
				id: item.id,
				label: item.name,
			})),
		);
	}, []);

	const handleCommitRemovePasskey = React.useCallback(
		async (passkey: KnownPasskeySummary): Promise<void> => {
			const result = await passkeyPorts.remove(passkey.id);
			if (result !== true) {
				throw new Error(
					result === 'step-up-required'
						? 'Confirm your recent passkey or authenticator factor in Security before removing this passkey.'
						: 'Passkey removal did not complete. Please retry.',
				);
			}
			// Drop the removed key optimistically and unconditionally trigger LiveSecurityView refresh
			// BEFORE any follow-up list() call so a transient list() error never leaves a stale key.
			setLoadedPasskeys((prev) => prev.filter((item) => item.id !== passkey.id));
			setPasskeyRefreshVersion((version) => version + 1);
			try {
				const refreshed = await passkeyPorts.list();
				setLoadedPasskeys(refreshed.map((item) => ({ id: item.id, label: item.name })));
			} catch {
				// LiveSecurityView reloads via passkeyRefreshVersion and surfaces its own error state if list still fails.
			}
		},
		[passkeyPorts],
	);

	return (
		<LiveSwitchboardShell
			navigation={navigation}
			knownPasskeys={loadedPasskeys}
			onCommitRemovePasskey={handleCommitRemovePasskey}
			centralWaitingCount={centralWaitingCount}
		>
			{navigation.page === '/approvals' && props.personLink !== undefined ? (
				<LiveApprovalsView
					organizationId={navigation.activeOrganization.organizationId}
					organizationName={navigation.activeOrganization.organizationName}
					personLink={props.personLink}
					canApproveMachines={navigation.showMachines === true}
					pendingLogins={navigation.pendingDevices ?? []}
					onWaitingCountChange={setCentralWaitingCount}
					{...(navigation.focusedApprovalId === undefined
						? {}
						: { focusedApprovalId: navigation.focusedApprovalId })}
					{...(props.sessionJoinApprovalPort === undefined
						? {}
						: { sessionJoinApprovalPort: props.sessionJoinApprovalPort })}
				/>
			) : navigation.page === '/approvals' ? (
				<ApprovalsHomeView
					organizationName={navigation.activeOrganization.organizationName}
					canApproveMachines={navigation.showMachines === true}
					pendingLogins={navigation.pendingDevices ?? []}
				/>
			) : navigation.page === '/me' ? (
				<LiveSecurityView
					passkeyPorts={passkeyPorts}
					linkedAccountsPorts={props.linkedAccountsPorts}
					onPasskeysChanged={handlePasskeysChanged}
					refreshVersion={passkeyRefreshVersion}
				/>
			) : (
				props.people
			)}
		</LiveSwitchboardShell>
	);
}
