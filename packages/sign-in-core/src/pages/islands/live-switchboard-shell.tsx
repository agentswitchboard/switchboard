import type {
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	Alert,
	AlertDescription,
	SwitchboardShell,
	toast,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import type { ComposeDraftStorage } from '@agent-collaboration/switchboard-ui/compose-draft';
import * as React from 'react';

import {
	signOutFailureMessage,
	switchboardSignOutPath,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	DeferredAgentSurface,
	type DeferredTaskMemory,
} from '#sign-in-core/pages/islands/agent-surface/deferred-agent-surface';
import { AgentLocationProvider } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import { mintBrowserUuidV7 } from '#sign-in-core/pages/islands/browser-person-link';
import {
	browserLocalStorage,
	LiveComposeNudgeHost,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	createPersonLinkComposeSender,
	type ComposeRequestSender,
} from '#sign-in-core/pages/islands/person-link-compose-sender';
import {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from '#sign-in-core/pages/islands/person-organization-choice';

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

function clearAgentPlacements(navigation: SignedInNavigationState): void {
	const prefix = `switchboard:agent-surface:v1:${navigation.personId ?? 'anon'}:`;
	try {
		const storage = window.localStorage;
		for (const key of Object.keys(storage)) {
			if (key.startsWith(prefix)) storage.removeItem(key);
		}
	} catch {
		// Storage can be unavailable. Sign-out must still finish.
	}
}

export function LiveSwitchboardShell(props: {
	readonly navigation: SignedInNavigationState;
	readonly children?: React.ReactNode;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	readonly onCommitCreateWorkspace?: (input: {
		readonly name: string;
		readonly description: string;
	}) => Promise<void> | void;
	readonly passkeyPorts?: Pick<PasskeyManagementPorts, 'list' | 'remove'>;
	/** Central's waiting approvals, counted in the badge beside the pending machine logins. */
	readonly centralWaitingCount?: number;
	/**
	 * The banner's element ID (default `status`). A page whose own content owns `id="status"`
	 * (`/organization-admin`'s `WorkspacesPanel`) names another, so the document has one `#status`.
	 */
	readonly statusElementId?: string;
	/** Lets the page use the full content width (a multi-pane Workbench); off, it keeps a column. */
	readonly fullBleed?: boolean;
	/** The person's link to central: the composer's default sender posts and nudges over it. */
	readonly personLink?: PersonLinkCallPorts;
	/** Replaces the default person-link sender (tests script central's answer through it). */
	readonly onSendComposeRequest?: ComposeRequestSender;
	/** Where the compose draft is kept; defaults to `window.localStorage`. */
	readonly composeDraftStorage?: ComposeDraftStorage | null;
	/** Mints each send's UUIDv7 operation ID; defaults to the browser's UUIDv7. */
	readonly createOperationId?: () => string;
}): React.ReactElement {
	const { navigation, personLink, onSendComposeRequest } = props;
	const activeOrganizationId = navigation.activeOrganization.organizationId;
	const [composeDraftStorage] = React.useState((): ComposeDraftStorage | null =>
		props.composeDraftStorage === undefined ? browserLocalStorage() : props.composeDraftStorage,
	);
	const sendComposeRequest = React.useMemo((): ComposeRequestSender | null => {
		if (onSendComposeRequest !== undefined) return onSendComposeRequest;
		if (personLink === undefined) return null;
		return createPersonLinkComposeSender({
			organizationId: activeOrganizationId,
			ports: personLink,
		});
	}, [onSendComposeRequest, personLink, activeOrganizationId]);
	const [status] = React.useState((): string =>
		takeOrganizationSwitchRefusal(browserSessionStorage()) ? organizationSwitchRefusedWords : '',
	);
	const [signOutError, setSignOutError] = React.useState<string | null>(null);
	const switchingRef = React.useRef(false);
	const signOutPendingRef = React.useRef(false);
	const [taskMemory, setTaskMemory] = React.useState<DeferredTaskMemory | null>(null);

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
				taskMemory?.clearPerson(navigation.personId ?? 'anon');
				clearAgentPlacements(navigation);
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
		<AgentLocationProvider key={`${navigation.personId ?? 'anon'}:${activeOrganizationId}`}>
			<DeferredAgentSurface
				navigation={navigation}
				{...(taskMemory === null ? {} : { taskMemory })}
				onMemoryReady={setTaskMemory}
				centralWaitingCount={props.centralWaitingCount ?? 0}
				knownPasskeys={props.knownPasskeys ?? []}
				knownWorkspaces={props.knownWorkspaces ?? []}
				{...(props.passkeyPorts ? { passkeyPorts: props.passkeyPorts } : {})}
				{...(personLink ? { personLink } : {})}
				{...(props.onCommitCreateWorkspace
					? { onCommitCreateWorkspace: props.onCommitCreateWorkspace }
					: {})}
			>
				{(shellSlots) => (
					<SwitchboardShell
						{...shellSlots}
						organizationName={navigation.activeOrganization.organizationName}
						activeRoute={routeForPage(navigation.page)}
						visibleRoutes={visibleRoutes}
						routeHrefs={LIVE_ROUTE_HREFS}
						{...(props.fullBleed === undefined ? {} : { fullBleed: props.fullBleed })}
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
						<LiveComposeNudgeHost
							key={activeOrganizationId}
							organizationId={activeOrganizationId}
							storage={composeDraftStorage}
							sendComposeRequest={sendComposeRequest}
							createOperationId={props.createOperationId ?? personLink?.nextId ?? mintBrowserUuidV7}
						>
							{props.children}
						</LiveComposeNudgeHost>
					</SwitchboardShell>
				)}
			</DeferredAgentSurface>
		</AgentLocationProvider>
	);
}
