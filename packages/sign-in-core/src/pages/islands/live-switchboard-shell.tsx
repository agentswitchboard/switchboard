import type {
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	Alert,
	AlertDescription,
	SwitchboardShell,
	toast,
	type ExtraNavDescriptor,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import type { ComposeDraftStorage } from '@agent-collaboration/switchboard-ui/compose-draft';
import * as React from 'react';

import {
	signOutFailureMessage,
	approvalContinuationSearch,
	parseApprovalsDeeplinkPath,
	switchboardSignOutPath,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	DeferredAgentSurface,
	type DeferredTaskMemory,
} from '#sign-in-core/pages/islands/agent-surface/deferred-agent-surface';
import { AgentLocationProvider } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
} from '#sign-in-core/pages/islands/browser-person-link';
import {
	browserLocalStorage,
	LiveComposeNudgeHost,
} from '#sign-in-core/pages/islands/live-compose-nudge';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import type { ComposeRequestSender } from '#sign-in-core/pages/islands/person-link-compose-sender';
import {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from '#sign-in-core/pages/islands/person-organization-choice';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

function lazyComposeSender(
	organizationId: OrganizationId,
	ports: PersonLinkCallPorts,
): ComposeRequestSender {
	let sender: Promise<ComposeRequestSender> | undefined;
	return async (request) => {
		sender ??= import('#sign-in-core/pages/islands/person-link-compose-sender')
			.then(({ createPersonLinkComposeSender }) =>
				createPersonLinkComposeSender({ organizationId, ports }),
			)
			.catch((error: unknown): never => {
				sender = undefined;
				throw error;
			});
		return (await sender)(request);
	};
}

function observeTokenMint(response: Response): Response {
	if (response.status === 401 || response.status === 303 || response.type === 'opaqueredirect') {
		const target = parseApprovalsDeeplinkPath(location.pathname);
		location.replace(
			'/sign-in' + (target.kind === 'deeplink' ? approvalContinuationSearch(target.requestId) : ''),
		);
	}
	return response;
}

export const signedInPersonLink: PersonLinkCallPorts = {
	nextId: mintBrowserUuidV7,
	openPersonLink: (organizationId) =>
		openBrowserPersonLink({
			organizationId,
			ports: {
				WebSocket,
				fetch: (input, init) =>
					fetch(input, { ...init, redirect: 'manual' }).then(observeTokenMint),
				consumePrebootTokenResponse: (id) => {
					const preboot = window['__switchboardPrebootWebToken'];
					if (preboot?.organizationId !== id) return undefined;
					delete window['__switchboardPrebootWebToken'];
					return preboot.promise.then(observeTokenMint);
				},
			},
		}),
};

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

interface ShellProps {
	readonly extraNavItems?: readonly ExtraNavDescriptor[];
	readonly onNavigate?: (href: string) => void;
	readonly navigation: SignedInNavigationState;
	readonly children?: React.ReactNode;
	readonly topbarTitleSlot?: React.ReactNode;
	readonly topbarRightSlot?: React.ReactNode;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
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
}

// Route views publish their toolbar and agent bindings to the persistent frame.
// Standalone consumers still own their frame.
const RouteShellContext = React.createContext<React.Dispatch<
	React.SetStateAction<ShellProps | null>
> | null>(null);

export function LiveSwitchboardShell(props: ShellProps): React.ReactElement {
	const publish = React.useContext(RouteShellContext);
	React.useLayoutEffect(() => {
		if (!publish) return undefined;
		publish(props);
		return (): void => publish(null);
	}, [publish, props]);
	return publish ? <>{props.children}</> : <SwitchboardFrame {...props} />;
}

export function SignedInAppShell(props: ShellProps): React.ReactElement {
	const [slots, publish] = React.useState<ShellProps | null>(null);
	return (
		<SwitchboardFrame {...(slots?.navigation === props.navigation ? slots : {})} {...props}>
			<RouteShellContext.Provider value={publish}>{props.children}</RouteShellContext.Provider>
		</SwitchboardFrame>
	);
}

function SwitchboardFrame(props: ShellProps): React.ReactElement {
	const { navigation, personLink, onSendComposeRequest } = props;
	const activeOrganizationId = navigation.activeOrganization.organizationId;
	const [composeDraftStorage] = React.useState((): ComposeDraftStorage | null =>
		props.composeDraftStorage === undefined ? browserLocalStorage() : props.composeDraftStorage,
	);
	const sendComposeRequest = React.useMemo((): ComposeRequestSender | null => {
		if (onSendComposeRequest !== undefined) return onSendComposeRequest;
		if (personLink === undefined) return null;
		return lazyComposeSender(activeOrganizationId, personLink);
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
		// Load cleanup before the POST. After the session ends, clearing tasks
		// and redirecting must not depend on another network request.
		void import('./agent-surface/agent-surface-sign-out')
			.then(async ({ clearAgentSurfaceForPerson }): Promise<void> => {
				const response = await fetch(switchboardSignOutPath, {
					method: 'POST',
					redirect: 'manual',
				});
				if (response.type !== 'opaqueredirect') throw new Error(signOutFailureMessage);
				clearAgentSurfaceForPerson({
					taskMemory,
					storage: browserLocalStorage(),
					personId: navigation.personId ?? 'anon',
				});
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
				{...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
				navigation={navigation}
				{...(taskMemory === null ? {} : { taskMemory })}
				onMemoryReady={setTaskMemory}
				centralWaitingCount={props.centralWaitingCount ?? 0}
				knownPasskeys={props.knownPasskeys ?? []}
				knownWorkspaces={props.knownWorkspaces ?? []}
				{...(props.passkeyPorts ? { passkeyPorts: props.passkeyPorts } : {})}
				{...(personLink ? { personLink } : {})}
			>
				{(shellSlots) => (
					<SwitchboardShell
						{...shellSlots}
						topbarTitleSlot={props.topbarTitleSlot}
						topbarRightSlot={props.topbarRightSlot}
						organizationName={navigation.activeOrganization.organizationName}
						activeRoute={routeForPage(navigation.page)}
						visibleRoutes={visibleRoutes}
						routeHrefs={LIVE_ROUTE_HREFS}
						{...(props.extraNavItems === undefined ? {} : { extraNavItems: props.extraNavItems })}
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
							if (href === undefined) return;
							if (props.onNavigate) props.onNavigate(href);
							else location.assign(href);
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
