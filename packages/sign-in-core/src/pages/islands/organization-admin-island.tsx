// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type {
	KnownWorkspaceSummary,
	WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui';
import { CeremonyFrame } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import type { ReactElement } from 'react';
import { z } from 'zod';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import {
	AgentPageLocation,
	AgentBoardsActive,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { BoardWorkspace } from '#sign-in-core/pages/islands/boards-inbox-calls';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import {
	signedInPersonLink,
	LiveSwitchboardShell,
} from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	buildCleanedCreateWorkspaceUrl,
	OrganizationAdmin,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
} from '#sign-in-core/pages/islands/organization-admin';
import type { OrganizationAdminPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import { canJoinWorkspacesAsOwnerForState } from '#sign-in-core/pages/islands/organization-admin-shell-capabilities';
import {
	OrganizationWorkspacesTabs,
	readWorkspacesSubTab,
	urlWithWorkspacesSubTab,
	type WorkspacesSubTab,
} from '#sign-in-core/pages/islands/organization-workspaces-tabs';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { lookupWorkspaceMemberCandidate } from '#sign-in-core/pages/islands/workspace-member-candidate-lookup';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

const viewerSessionSchema = z.object({
	user: z.object({ id: z.string().min(1) }).optional(),
});

export async function loadViewerPersonId(
	fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
	try {
		const response = await fetchImpl('/api/auth/get-session', {
			method: 'GET',
			credentials: 'same-origin',
		});
		if (!response.ok) return undefined;
		const parsed = viewerSessionSchema.safeParse(await response.json().catch((): null => null));
		return parsed.success ? parsed.data.user?.id : undefined;
	} catch {
		return undefined;
	}
}

const organizationAdminPorts: OrganizationAdminPorts = {
	...signedInPersonLink,
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
	loadViewerPersonId: () => loadViewerPersonId(),
	reload: (): void => location.reload(),
};

function OrganizationAdminShellRoute(props: {
	readonly state: Extract<SignInIslandState, { readonly kind: 'organization-admin' }> & {
		readonly navigation?: SignedInNavigationState;
	};
}): ReactElement {
	const { state } = props;
	const [initialDraft] = React.useState<CreateWorkspaceDraftInput | null>(() =>
		typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [createSheetOpen, setCreateSheetOpen] = React.useState(() => initialDraft !== null);
	const [workspaceName, setWorkspaceName] = React.useState(() => initialDraft?.name ?? '');
	const [workspaceDescription, setWorkspaceDescription] = React.useState(
		() => initialDraft?.description ?? '',
	);
	const [knownWorkspaces, setKnownWorkspaces] = React.useState<readonly KnownWorkspaceSummary[]>(
		[],
	);

	React.useEffect(() => {
		if (
			typeof window === 'undefined' ||
			readCreateWorkspaceDraftFromSearch(window.location.search) === null
		) {
			return;
		}
		window.history.replaceState(
			window.history.state,
			'',
			buildCleanedCreateWorkspaceUrl(window.location),
		);
	}, []);

	const [boardWorkspaces, setBoardWorkspaces] = React.useState<readonly BoardWorkspace[] | null>(
		null,
	);
	const [tabSlot, setTabSlot] = React.useState<HTMLDivElement | null>(null);
	const [initialSubTab] = React.useState<WorkspacesSubTab>(() =>
		readWorkspacesSubTab(typeof window === 'undefined' ? '' : window.location.search),
	);
	// Boards & Inbox is a multi-pane Workbench that uses the full width; Manage keeps the column.
	const [activeSubTab, setActiveSubTab] = React.useState<WorkspacesSubTab>(initialSubTab);

	const handleWorkspacesChanged = React.useCallback(
		(items: readonly OrganizationWorkspace[]): void => {
			setKnownWorkspaces(
				items.map((item) => ({
					id: item.workspaceId,
					name: item.name,
				})),
			);
			setBoardWorkspaces(
				items
					.filter((item) => item.state === 'active')
					.map((item) => ({ workspaceId: item.workspaceId, name: item.name })),
			);
		},
		[],
	);

	const handleSubTabChange = React.useCallback((tab: WorkspacesSubTab): void => {
		setActiveSubTab(tab);
		window.history.replaceState(
			window.history.state,
			'',
			urlWithWorkspacesSubTab(window.location, tab),
		);
	}, []);

	const lookupAddMemberCandidate = React.useCallback(
		(email: string): Promise<WorkspaceMemberCandidateLookup> =>
			lookupWorkspaceMemberCandidate({ organizationId: state.organizationId, email }),
		[state.organizationId],
	);

	const admin = (
		<OrganizationAdmin
			organizationId={state.organizationId}
			organizationName={state.organizationName}
			{...(state.viewerPersonId === undefined ? {} : { viewerPersonId: state.viewerPersonId })}
			operationId={state.operationId}
			showPeopleLink={state.showPeopleLink && state.navigation === undefined}
			// The shell supplies the visible page title and the tabs supply its accessible heading.
			pageTitleFromHost={state.navigation !== undefined}
			ports={organizationAdminPorts}
			createDraft={{
				open: createSheetOpen,
				name: workspaceName,
				description: workspaceDescription,
				onOpenChange: setCreateSheetOpen,
				onNameChange: setWorkspaceName,
				onDescriptionChange: setWorkspaceDescription,
			}}
			onWorkspacesChanged={handleWorkspacesChanged}
			canJoinWorkspacesAsOwner={canJoinWorkspacesAsOwnerForState(state)}
			lookupAddMemberCandidate={lookupAddMemberCandidate}
		/>
	);
	return state.navigation === undefined ? (
		<CeremonyFrame wide>{admin}</CeremonyFrame>
	) : (
		<LiveSwitchboardShell
			navigation={state.navigation}
			knownWorkspaces={knownWorkspaces}
			topbarRightSlot={<div ref={setTabSlot} data-workspaces-switch="" />}
			personLink={signedInPersonLink}
			// WorkspacesPanel owns this page's `#status`; the shell banner takes another ID.
			statusElementId="shell-status"
			fullBleed={activeSubTab === 'boards'}
		>
			{activeSubTab === 'manage' ? (
				<AgentPageLocation
					page="workspaces"
					selection={null}
					listFilter={null}
					visibleItems={knownWorkspaces.map(({ id, name }) => ({
						itemKind: 'workspace',
						itemId: id,
						title: name,
					}))}
					availableCardKinds={['createWorkspace']}
				/>
			) : null}
			<AgentBoardsActive.Provider value={activeSubTab === 'boards'}>
				<OrganizationWorkspacesTabs
					initialTab={initialSubTab}
					topbarSlot={tabSlot}
					manage={admin}
					organizationId={state.organizationId}
					workspaces={boardWorkspaces}
					ports={signedInPersonLink}
					onTabChange={handleSubTabChange}
				/>
			</AgentBoardsActive.Provider>
		</LiveSwitchboardShell>
	);
}

export function renderOrganizationAdminIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind === 'signed-in-app' && state.initialRouteContext?.kind === 'organization-admin') {
		const { navigation } = state;
		const { organizationId, organizationName } = navigation.activeOrganization;
		return (
			<OrganizationAdminShellRoute
				state={{
					...state.initialRouteContext,
					organizationId,
					organizationName,
					showPeopleLink: navigation.destinations.includes('/people'),
					navigation,
				}}
			/>
		);
	}
	return state.kind === 'organization-admin' ? <OrganizationAdminShellRoute state={state} /> : null;
}
