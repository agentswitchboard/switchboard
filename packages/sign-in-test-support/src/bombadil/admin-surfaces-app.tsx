/**
 * Browser entry for the Bombadil admin surfaces: the signed-in shell's Workspaces
 * (`/organization-admin`), People and Security destinations, the ones the live shell links
 * (live-switchboard-shell.tsx `LIVE_ROUTE_HREFS`), each mounting the real production panel with
 * controlled in-memory state. The live shell has no Machines destination; the only machine UI in
 * production is the enrollment-revoke control (with its confirmation dialog) inside the Workspaces
 * panel, and that is what this surface exercises. Every state change posts a small event to the
 * loopback fixture server.
 *
 * Test-only fault: `?fault=stale-count` makes the "Active Workspaces (n)" header show one more than
 * the rows listed once a sheet or dialog has been opened, in this wrapper only, so
 * `countConsistency` has a known-wrong build.
 */
import {
	PeoplePanel,
	SecurityPanel,
	WorkspaceMembersSheet,
	WorkspacesPanel,
	type MemberRemovalState,
	type WorkspaceJoinRequestDecision,
	type WorkspaceJoinRequestRow,
	type WorkspaceListItem,
	type WorkspaceMembershipStatus,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import { SwitchboardShell, type SwitchboardDestination } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import { createRoot } from 'react-dom/client';

import {
	adminFixtureAudit,
	adminFixtureEnrollmentId,
	adminFixtureJoinRequests,
	adminFixtureMembership,
	adminFixturePasskeys,
	adminFixturePeople,
	adminFixtureWorkspaceMembers,
	adminFixtureWorkspaces,
	type AdminFixtureEvent,
} from '#sign-in-test-support/bombadil/admin-surfaces-seed';

const fixtureEventPath = '/api/fixture-decide';
const adminRoutes = ['workspaces', 'people', 'security'] as const;
const enrollmentIdPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function postEvent(event: AdminFixtureEvent): void {
	void fetch(fixtureEventPath, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(event),
	});
}

/**
 * The known-wrong build: keeps the "Active Workspaces (n)" header one above the rows listed.
 * Idempotent, so the observer settles after its own write.
 */
function skewActiveWorkspacesHeader(root: HTMLElement): () => void {
	const apply = (): void => {
		const header = [...root.querySelectorAll('[data-sb-view="workspaces"] div')].find((element) =>
			/^Active Workspaces \(\d+\)$/u.test(element.textContent?.trim() ?? ''),
		);
		if (header === undefined) return;
		const rows = root.querySelectorAll('[data-sb-view="workspaces"] [data-workspace-row]').length;
		const skewed = String(rows + 1);
		const walker = root.ownerDocument.createTreeWalker(header, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
			if (node instanceof Text && /^\d+$/u.test(node.data.trim())) {
				if (node.data !== skewed) node.data = skewed;
				return;
			}
		}
	};
	const observer = new MutationObserver(apply);
	observer.observe(root, { subtree: true, childList: true, characterData: true });
	apply();
	return (): void => {
		observer.disconnect();
	};
}

function AdminSurfacesApp(props: { readonly fault: string | null }): React.ReactElement {
	const rootRef = React.useRef<HTMLDivElement | null>(null);
	const [route, setRoute] = React.useState<SwitchboardDestination>('workspaces');
	const [workspaces, setWorkspaces] =
		React.useState<readonly WorkspaceListItem[]>(adminFixtureWorkspaces);
	const [membership, setMembership] =
		React.useState<Readonly<Record<string, WorkspaceMembershipStatus>>>(adminFixtureMembership);
	const [joinRequests, setJoinRequests] =
		React.useState<Readonly<Record<string, readonly WorkspaceJoinRequestRow[]>>>(
			adminFixtureJoinRequests,
		);
	const [membersSheetWorkspaceId, setMembersSheetWorkspaceId] = React.useState<string | null>(null);
	const [createSheetOpen, setCreateSheetOpen] = React.useState(false);
	const [enrollmentId, setEnrollmentId] = React.useState(adminFixtureEnrollmentId);
	const [enrollmentInvalid, setEnrollmentInvalid] = React.useState(false);
	const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
	const [people, setPeople] = React.useState(adminFixturePeople);
	const [removal, setRemoval] = React.useState<MemberRemovalState>({ kind: 'idle' });
	const [passkeys, setPasskeys] = React.useState(adminFixturePasskeys);
	const [overlayOpened, setOverlayOpened] = React.useState(false);

	React.useEffect(() => {
		const root = rootRef.current;
		if (props.fault !== 'stale-count' || !overlayOpened || root === null) return undefined;
		return skewActiveWorkspacesHeader(root);
	}, [props.fault, overlayOpened]);

	const decideJoinRequest = (
		joinRequestId: string,
		decision: WorkspaceJoinRequestDecision,
	): void => {
		setJoinRequests((previous) =>
			Object.fromEntries(
				Object.entries(previous).map(([workspaceId, rows]) => [
					workspaceId,
					rows.map((row) =>
						row.joinRequestId === joinRequestId && row.state === 'pending'
							? { ...row, state: decision === 'approve' ? 'approved' : 'declined' }
							: row,
					),
				]),
			),
		);
		postEvent({ kind: 'joinRequestDecided', joinRequestId, decision });
	};

	const membersSheetWorkspace = workspaces.find(
		(workspace) => workspace.id === membersSheetWorkspaceId,
	);

	const workspacesPanel = (
		<WorkspacesPanel
			organizationName="staging"
			workspaces={workspaces}
			audit={adminFixtureAudit}
			statusMessage={statusMessage}
			statusTone="info"
			membershipStatus={membership}
			onOpenMembers={(workspaceId): void => {
				setOverlayOpened(true);
				setMembersSheetWorkspaceId(workspaceId);
			}}
			onJoinWorkspaceAsOwner={(workspaceId): void => {
				setMembership((previous) => ({
					...previous,
					[workspaceId]: { kind: 'joined', role: 'workspace_manager' },
				}));
				postEvent({ kind: 'workspaceJoined', workspaceId });
			}}
			createSheetOpen={createSheetOpen}
			onCreateSheetOpenChange={(open): void => {
				if (open) setOverlayOpened(true);
				setCreateSheetOpen(open);
			}}
			onCreateWorkspace={(input): void => {
				const name = input.name.trim();
				if (name.length === 0) return;
				const id = `ws-created-${String(workspaces.length + 1)}`;
				setWorkspaces((previous) => [
					...previous,
					{ id, name, description: input.description, status: 'Active' },
				]);
				setMembership((previous) => ({
					...previous,
					[id]: { kind: 'joined', role: 'workspace_manager' },
				}));
				setCreateSheetOpen(false);
				postEvent({ kind: 'workspaceCreated', name });
			}}
			machineRevoke={{
				value: enrollmentId,
				onValueChange: setEnrollmentId,
				invalid: enrollmentInvalid,
				onClearInvalid: (): void => {
					setEnrollmentInvalid(false);
				},
				requireConfirmation: true,
				validate: (candidate): boolean => {
					const valid = enrollmentIdPattern.test(candidate);
					if (valid) setOverlayOpened(true);
					return valid;
				},
				onSubmit: (candidate): void => {
					if (!enrollmentIdPattern.test(candidate)) {
						setEnrollmentInvalid(true);
						return;
					}
					setEnrollmentId('');
					setStatusMessage(`Machine enrollment ${candidate} revoked.`);
					postEvent({ kind: 'machineRevoked', enrollmentId: candidate });
				},
			}}
			membersSheetSlot={
				membersSheetWorkspace === undefined ? null : (
					<WorkspaceMembersSheet
						open={membersSheetWorkspaceId !== null}
						onOpenChange={(open): void => {
							if (!open) setMembersSheetWorkspaceId(null);
						}}
						workspaceId={membersSheetWorkspace.id}
						workspaceName={membersSheetWorkspace.name}
						members={adminFixtureWorkspaceMembers[membersSheetWorkspace.id] ?? []}
						hasMore={false}
						onLoadMore={(): void => undefined}
						canManageMembers
						viewerIsLastWorkspaceManager={false}
						onChangeMemberRole={(): void => undefined}
						onRemoveMember={(): void => undefined}
						joinRequests={{
							requests: joinRequests[membersSheetWorkspace.id] ?? [],
							hasMore: false,
							onLoadMore: (): void => undefined,
							onDecide: decideJoinRequest,
						}}
					/>
				)
			}
		/>
	);

	const content =
		route === 'people' ? (
			<PeoplePanel
				organizationName="staging"
				memberTotal={people.length}
				members={people}
				removal={removal}
				onAskRemoveMember={(email): void => {
					setRemoval({ kind: 'confirming', email });
				}}
				onKeepMember={(): void => {
					setRemoval({ kind: 'idle' });
				}}
				onConfirmRemoveMember={(email): void => {
					setPeople((previous) => previous.filter((person) => person.email !== email));
					setRemoval({ kind: 'idle' });
					postEvent({ kind: 'memberRemoved', email });
				}}
			/>
		) : route === 'security' ? (
			<SecurityPanel
				passkeys={passkeys}
				onAddPasskey={(): void => undefined}
				onRemovePasskey={(passkey): void => {
					setPasskeys((previous) => previous.filter((item) => item.id !== passkey.id));
					postEvent({ kind: 'passkeyRemoved', passkeyId: passkey.id });
				}}
			/>
		) : (
			workspacesPanel
		);

	return (
		<div ref={rootRef} data-fixture-surface="admin">
			<SwitchboardShell
				organizationName="staging"
				activeRoute={route}
				visibleRoutes={adminRoutes}
				account={{ name: 'Operator', email: 'operator@example.invalid', roleLabel: 'Owner' }}
				onSelectRoute={setRoute}
				onSignOut={(): void => undefined}
			>
				{content}
			</SwitchboardShell>
		</div>
	);
}

const mountPoint = document.getElementById('switchboard-root');
if (mountPoint !== null) {
	const fault = new URLSearchParams(window.location.search).get('fault');
	createRoot(mountPoint).render(<AdminSurfacesApp fault={fault} />);
}
