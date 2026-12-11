import {
	PeoplePanel,
	SecurityPanel,
	WorkspaceMembersSheet,
	WorkspacesPanel,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberRow,
	type WorkspaceMembershipStatus,
	type WorkspaceRole,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
	toast,
} from '@agent-collaboration/switchboard-ui';
import { useState, type ReactElement } from 'react';

import { BoardsWorkbenchDemo } from './boards-workbench-demo';
import {
	DEMO_ORGANIZATION_MEMBERS,
	DEMO_VIEWER,
	type PasskeyFixture,
	type PrototypeState,
	type WorkspaceFixture,
} from './prototype-state';

export type UpdateDemoWorkspace = (
	workspaceId: string,
	update: (workspace: WorkspaceFixture) => WorkspaceFixture,
) => void;

function membershipStatusForWorkspace(workspace: WorkspaceFixture): WorkspaceMembershipStatus {
	const viewer = workspace.members.find((member) => member.personId === DEMO_VIEWER.personId);
	if (viewer !== undefined) return { kind: 'joined', role: viewer.role };
	const hasPendingRequest = workspace.joinRequests.some(
		(request) => request.requesterPersonId === DEMO_VIEWER.personId && request.state === 'pending',
	);
	return {
		kind: hasPendingRequest ? 'joinPending' : 'notJoined',
		canJoinAsOwner: true,
		archived: workspace.status !== 'active',
	};
}

function enrollWorkspaceMember(input: {
	readonly workspace: WorkspaceFixture;
	readonly person: WorkspaceMemberCandidate;
	readonly role: WorkspaceRole;
	readonly approvedRequestId?: string;
}): WorkspaceFixture {
	const { workspace, person, role, approvedRequestId } = input;
	if (workspace.members.some((member) => member.personId === person.personId)) return workspace;
	return {
		...workspace,
		members: [...workspace.members, { ...person, role }],
		joinRequests: workspace.joinRequests.map((request) => {
			if (request.requesterPersonId !== person.personId || request.state !== 'pending')
				return request;
			return request.joinRequestId === approvedRequestId
				? { ...request, state: 'approved', resolutionReason: 'managerApproved' }
				: { ...request, state: 'superseded', resolutionReason: 'directEnrollment' };
		}),
	};
}

function DemoWorkspaceMembers(props: {
	readonly workspace: WorkspaceFixture;
	readonly onClose: () => void;
	readonly onUpdate: (update: (workspace: WorkspaceFixture) => WorkspaceFixture) => void;
}): ReactElement | null {
	const { workspace, onUpdate } = props;
	const viewer = workspace.members.find((member) => member.personId === DEMO_VIEWER.personId);
	if (viewer === undefined) return null;
	const managerCount = workspace.members.filter(
		(member) => member.role === 'workspace_manager',
	).length;
	const members = workspace.members.map((member): WorkspaceMemberRow => ({
		...member,
		membershipId: member.personId,
		isSelf: member.personId === viewer.personId,
		isLastWorkspaceManager: member.role === 'workspace_manager' && managerCount === 1,
	}));
	const candidates = DEMO_ORGANIZATION_MEMBERS.filter(
		(person) => !workspace.members.some((member) => member.personId === person.personId),
	);
	const canManageMembers = viewer.role === 'workspace_manager';
	const viewerIsLastWorkspaceManager = canManageMembers && managerCount === 1;

	return (
		<WorkspaceMembersSheet
			open
			onOpenChange={(open): void => {
				if (!open) props.onClose();
			}}
			workspaceId={workspace.id}
			workspaceName={workspace.name}
			members={members}
			hasMore={false}
			onLoadMore={(): void => {}}
			canManageMembers={canManageMembers}
			viewerIsLastWorkspaceManager={viewerIsLastWorkspaceManager}
			addMember={{
				candidates,
				onAddMember: ({ personId, role }): void => {
					const person = candidates.find((candidate) => candidate.personId === personId);
					if (person === undefined) return;
					onUpdate((current) => enrollWorkspaceMember({ workspace: current, person, role }));
				},
			}}
			onChangeMemberRole={(membershipId, role): void => {
				onUpdate((current) => ({
					...current,
					members: current.members.map((member) =>
						member.personId === membershipId ? { ...member, role } : member,
					),
				}));
			}}
			onRemoveMember={(membershipId): void => {
				onUpdate((current) => ({
					...current,
					members: current.members.filter((member) => member.personId !== membershipId),
				}));
			}}
			onLeaveWorkspace={(): void => {
				onUpdate((current) => ({
					...current,
					members: current.members.filter((member) => member.personId !== viewer.personId),
				}));
				props.onClose();
			}}
			joinRequests={{
				requests: workspace.joinRequests,
				hasMore: false,
				onLoadMore: (): void => {},
				onDecide: (joinRequestId, decision): void => {
					onUpdate((current) => {
						const request = current.joinRequests.find(
							(item) => item.joinRequestId === joinRequestId && item.state === 'pending',
						);
						if (request === undefined) return current;
						if (decision === 'decline') {
							return {
								...current,
								joinRequests: current.joinRequests.map((item) =>
									item === request
										? { ...item, state: 'declined', resolutionReason: 'managerDeclined' }
										: item,
								),
							};
						}
						const person = DEMO_ORGANIZATION_MEMBERS.find(
							(candidate) => candidate.personId === request.requesterPersonId,
						);
						if (person === undefined) return current;
						return enrollWorkspaceMember({
							workspace: current,
							person,
							role: request.requestedRole,
							approvedRequestId: joinRequestId,
						});
					});
				},
			}}
		/>
	);
}

/** The live `/workspaces` page's two views; Boards & Inbox opens first, as it does there. */
type DemoWorkspacesTab = 'boards' | 'manage';

/**
 * The Workspaces page as the live route lays it out (`OrganizationWorkspacesTabs`): one title with
 * `Boards & Inbox | Manage` beside it. Both views stay mounted, so a Boards selection or a Manage
 * sheet survives switching.
 */
export function WorkspacesSectionView(props: {
	readonly state: PrototypeState;
	readonly onOpenCreateWorkspaceSheet: () => void;
	readonly onUpdateWorkspace: UpdateDemoWorkspace;
}): ReactElement {
	const [tab, setTab] = useState<DemoWorkspacesTab>('boards');
	const [membersWorkspaceId, setMembersWorkspaceId] = useState<string | null>(null);
	const { workspaces, audit } = props.state;
	const isPhone = props.state.viewport === 'phone';
	const membersWorkspace = workspaces.find((workspace) => workspace.id === membersWorkspaceId);
	const membershipStatus = Object.fromEntries(
		workspaces.map((workspace) => [workspace.id, membershipStatusForWorkspace(workspace)]),
	);
	return (
		<>
			<Tabs
				value={tab}
				onValueChange={(value): void => {
					if (value === 'boards' || value === 'manage') setTab(value);
				}}
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<h1 className="text-xl font-semibold tracking-tight text-foreground">Workspaces</h1>
					<TabsList aria-label="Workspaces view" layout="fit">
						<TabsTrigger value="boards">Boards & Inbox</TabsTrigger>
						<TabsTrigger value="manage">Manage</TabsTrigger>
					</TabsList>
				</div>
				<TabsContent value="boards" keepMounted>
					<BoardsWorkbenchDemo
						workspaces={workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name }))}
						isPhone={isPhone}
					/>
				</TabsContent>
				<TabsContent value="manage" keepMounted>
					<WorkspacesPanel
						isPhone={isPhone}
						pageTitleFromHost
						workspaces={workspaces}
						audit={audit}
						membershipStatus={membershipStatus}
						onOpenMembers={setMembersWorkspaceId}
						onJoinWorkspaceAsOwner={(workspaceId): void => {
							props.onUpdateWorkspace(workspaceId, (workspace) =>
								enrollWorkspaceMember({
									workspace,
									person: DEMO_VIEWER,
									role: 'workspace_manager',
								}),
							);
						}}
						onNewWorkspace={props.onOpenCreateWorkspaceSheet}
						onCopyWorkspaceId={(workspaceId): void => {
							toast.success(`Copied ${workspaceId}`);
						}}
					/>
				</TabsContent>
			</Tabs>
			{membersWorkspace === undefined ? null : (
				<DemoWorkspaceMembers
					key={membersWorkspace.id}
					workspace={membersWorkspace}
					onClose={(): void => setMembersWorkspaceId(null)}
					onUpdate={(update): void => props.onUpdateWorkspace(membersWorkspace.id, update)}
				/>
			)}
		</>
	);
}

export function PeopleSectionView(props: { readonly passkeyCount: number }): ReactElement {
	return (
		<PeoplePanel
			members={[
				{
					id: DEMO_VIEWER.personId,
					name: DEMO_VIEWER.displayName,
					email: DEMO_VIEWER.email,
					roleLabel: 'Owner',
					statusLabel: 'Active',
					securitySummary: `${String(props.passkeyCount)} passkeys`,
				},
			]}
		/>
	);
}

export function SecuritySectionView(props: {
	readonly isPhone: boolean;
	readonly passkeys: readonly PasskeyFixture[];
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onRequestRemovePasskey: (passkey: PasskeyFixture) => void;
}): ReactElement {
	return (
		<SecurityPanel
			isPhone={props.isPhone}
			passkeys={props.passkeys}
			onAddPasskey={(): void => {
				props.onOpenFactorSetup('passkey');
			}}
			onRemovePasskey={props.onRequestRemovePasskey}
			onSetupTotp={(): void => {
				props.onOpenFactorSetup('totp');
			}}
			onRegenerateRecoveryCodes={(): void => {
				toast.success('Recovery codes regenerated');
			}}
		/>
	);
}
