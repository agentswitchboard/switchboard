/** @jsxImportSource react */
import type {
	WorkspaceMemberCandidate,
	WorkspaceMemberCandidateLookup,
	WorkspaceMembershipRefusal as SheetMembershipRefusal,
	WorkspacesPanelProps,
} from '@agent-collaboration/switchboard-auth-ui';
import { useMemo, useState, useRef, type ReactNode } from 'react';

import {
	useCallerMemberships,
	type MembershipOrderClock,
} from '#sign-in-core/pages/islands/workspace-caller-memberships';
import {
	useWorkspaceJoinRequests,
	type WorkspaceJoinRequestsView,
	type WorkspaceMembersStatusTone,
} from '#sign-in-core/pages/islands/workspace-join-requests-controller';
import {
	memberWriteActions,
	type MemberWrite,
	type MemberWriteOperation,
} from '#sign-in-core/pages/islands/workspace-member-write-actions';
import {
	WorkspaceMembersSheetBinding,
	type MembersSheetActions,
	type MembersView,
} from '#sign-in-core/pages/islands/workspace-members-sheet-binding';
import {
	appendMemberPage,
	callerMembershipForRole,
	hiddenWorkspaceIdsOf,
	isActiveCallerMembership,
	membershipStatusByWorkspace,
	sheetRefusalOf,
	upsertMemberRecord,
	visibleWorkspacesOf,
	withoutMemberRecord,
	type DescribePerson,
	type DirectorySnapshot,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import {
	createWorkspaceMembershipClient,
	mapWorkspaceMembershipRefusalMessage,
	type ConfirmSecondFactor,
	type WorkspaceCallOutcome,
	type WorkspaceJoinRequestPort,
	type WorkspaceMembershipClient,
	type WorkspaceMembershipPort,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	MembershipCursor,
	WorkspaceMembershipRefusal,
	WorkspaceMembershipReply,
} from '#sign-in-core/person-link/workspace-membership-wire';

import { useMountedRef } from './island-subscriptions';
import {
	initialGovernanceSheetSyncState,
	readMembersPages,
	reduceGovernanceSheetSyncState,
	targetPagesForGovernanceRefresh,
	useWorkspaceGovernanceLiveObserver,
	type GovernanceSheetSyncEvent,
	type GovernanceSheetSyncState,
} from './live-sync/workspace-governance-live-observers';
import type { PersonLinkStore } from './person-link-store';

export type { WorkspaceJoinRequestsView, WorkspaceMembersStatusTone };

export interface WorkspaceMembersControllerProps {
	/** Absent until migration 0028's transport is wired: the controller then adds nothing. */
	readonly membershipPort: WorkspaceMembershipPort | undefined;
	readonly joinRequestPort: WorkspaceJoinRequestPort | undefined;
	readonly workspaces: readonly OrganizationWorkspace[];
	readonly viewerPersonId: string | undefined;
	/** Org Owner capability to self-join an unjoined workspace (R6), decided by the page. */
	readonly canJoinAsOwner: boolean;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
	/** The page's step-up prompt, shown inside the open sheet so the modal never hides it. */
	readonly stepUpSlot: ReactNode;
	readonly onStatus: (message: string, tone: WorkspaceMembersStatusTone) => void;
	readonly onClearStatus?: (message: string) => void;
	/**
	 * Declines the page's waiting step-up at once (it settles `false`, so no retry is sent). Called
	 * when the person closes the sheet and when central hides the open sheet's workspace.
	 */
	readonly cancelSecondFactor?: () => void;
	readonly describePerson?: DescribePerson;
	/** Active organization members who could be added, chosen from a list (fixtures and GenUI). */
	readonly addMemberCandidates?: readonly WorkspaceMemberCandidate[];
	/** Resolves an exact email to one active organization member for Add member (the live page). */
	readonly lookupAddMemberCandidate?: (email: string) => Promise<WorkspaceMemberCandidateLookup>;
	/** The page's order clock, shared with its directory reads (`applyDirectorySnapshot`). */
	readonly orderClock?: MembershipOrderClock;
	/** Active SPA person-link store; when present, live `workspaces` notices refresh open sheets. */
	readonly store?: PersonLinkStore | null;
	/** Injectable clock for stamping initial sheet open freshness. */
	readonly now?: () => number;
}

/** The `WorkspacesPanel` membership props; all optional, so `{}` leaves the panel as it was. */
export type WorkspaceMembershipPanelProps = Pick<
	WorkspacesPanelProps,
	| 'membershipStatus'
	| 'onOpenMembers'
	| 'onJoinWorkspaceAsOwner'
	| 'joiningWorkspaceId'
	| 'membersSheetSlot'
>;

export interface WorkspaceMembersController {
	readonly panelProps: WorkspaceMembershipPanelProps;
	/** The workspaces this caller may see (R8; see `visibleWorkspacesOf`). */
	readonly visibleWorkspaces: readonly OrganizationWorkspace[];
	/** Workspaces hidden from this caller by membership, whatever the directory lists (R8). */
	readonly hiddenWorkspaceIds: ReadonlySet<string>;
	readonly membersSheetOpen: boolean;
	/** The open workspace's join requests, for an active Workspace Manager. */
	readonly joinRequests: WorkspaceJoinRequestsView;
	/**
	 * A directory listing the page read: updates each row (a created workspace, a role changed
	 * elsewhere) and invalidates what it says the caller lost or no longer manages.
	 */
	readonly applyDirectorySnapshot: (snapshot: DirectorySnapshot) => void;
	readonly applyDirectoryPage: (snapshot: DirectorySnapshot) => void;
}

/** One opening of one workspace's sheet; reopening, switching or closing starts a new one. */
interface SheetSession {
	readonly workspaceId: string;
	readonly session: number;
}

const unavailableWords = 'Switchboard is unavailable. Try again.';
const notConfirmedWords = 'Not confirmed; nothing was changed.';

/**
 * Workspace membership on `/organization-admin`: each row's membership, the members sheet, its
 * writes and the Org Owner's self-join. A write whose reply was lost keeps its operation ID, so
 * repeating the same change resends the same operation and central answers it once (for example
 * the caller-bound `left` receipt).
 */
export function useWorkspaceMembersController(
	props: WorkspaceMembersControllerProps,
): WorkspaceMembersController {
	const { membershipPort, onStatus, nextId, confirmSecondFactor } = props;
	const client = useMemo(
		(): WorkspaceMembershipClient | null =>
			membershipPort === undefined ? null : createWorkspaceMembershipClient(membershipPort),
		[membershipPort],
	);
	const {
		callerMemberships,
		answerCallerMembership,
		answerNoLongerManager,
		applyDirectory,
		applyDirectoryPage,
	} = useCallerMemberships({
		membershipPort,
		orderClock: props.orderClock,
		onUnavailable: (): void => {
			onStatus('Workspace memberships are unavailable. Refresh to try again.', 'destructive');
		},
	});
	const [members, setMembers] = useState<MembersView | null>(null);
	const [busy, setBusy] = useState(false);
	const [refusal, setRefusal] = useState<SheetMembershipRefusal | null>(null);
	const [joiningWorkspaceId, setJoiningWorkspaceId] = useState<string | null>(null);
	const [syncState, setSyncState] = useState<GovernanceSheetSyncState>(
		initialGovernanceSheetSyncState,
	);
	const syncStateRef = useRef<GovernanceSheetSyncState>(initialGovernanceSheetSyncState());
	function dispatchSync(event: GovernanceSheetSyncEvent): void {
		const next = reduceGovernanceSheetSyncState(syncStateRef.current, event);
		syncStateRef.current = next;
		setSyncState(next);
	}
	const now = props.now ?? Date.now;
	const mounted = useMountedRef();
	const sheet = useRef<SheetSession | null>(null);
	const sessions = useRef(0);
	/** Bumped by every opening, closing and committed write; a members read from before is stale. */
	const readGeneration = useRef(0);
	/** Bumped when a live refresh applies fresh rows; an older imperative read must not overwrite it. */
	const liveRefreshEpoch = useRef(0);
	const lastLiveLoadErrorRef = useRef<string | null>(null);
	/** Per workspace, bumped by `notMember` or `left`: nothing sent before may touch its roster. */
	const epochs = useRef(new Map<string, number>());
	/**
	 * Per workspace, bumped when central says the caller no longer manages it: a manager write or
	 * decision sent before may not ask for a step-up or retry, though the roster stays.
	 */
	const authorityEpochs = useRef(new Map<string, number>());
	/** Operation IDs of writes that got no answer, keyed by the write's intent. */
	const unansweredOperations = useRef(new Map<string, string>());
	const joinRequests = useWorkspaceJoinRequests({
		store: props.store ?? null,
		now,
		liveActive:
			members !== null &&
			refusal !== 'NotMember' &&
			callerMemberships.get(members.workspaceId) === 'activeManager',
		joinRequestPort: props.joinRequestPort,
		confirmSecondFactor,
		nextId,
		onStatus,
		...(props.onClearStatus === undefined ? {} : { onClearStatus: props.onClearStatus }),
		onMembershipAdded: (workspaceId, membership, startedEpoch): void => {
			if (epochOf(workspaceId) !== startedEpoch) return;
			readGeneration.current += 1;
			setMembers((current) =>
				current?.workspaceId === workspaceId
					? { ...current, records: upsertMemberRecord(current.records, membership) }
					: current,
			);
		},
		onWorkspaceHidden: (workspaceId): void => {
			hideWorkspace(workspaceId);
		},
		onDemotedFromManager: (workspaceId): void => {
			demoteFromManager(workspaceId);
		},
		workspaceEpoch: (workspaceId): number => epochOf(workspaceId),
		managerAuthority: (workspaceId): number => authorityOf(workspaceId),
	});

	function clearLastLiveLoadError(): void {
		if (lastLiveLoadErrorRef.current === null) return;
		props.onClearStatus?.(lastLiveLoadErrorRef.current);
		lastLiveLoadErrorRef.current = null;
	}

	/** The sheet session a write or read started in, if that workspace's sheet was open then. */
	function sessionFor(workspaceId: string): SheetSession | null {
		return sheet.current?.workspaceId === workspaceId ? sheet.current : null;
	}

	function isCurrent(started: SheetSession | null): started is SheetSession {
		return started !== null && sheet.current?.session === started.session;
	}

	function isOpenOn(workspaceId: string): boolean {
		return sheet.current?.workspaceId === workspaceId;
	}

	function epochOf(workspaceId: string): number {
		return epochs.current.get(workspaceId) ?? 0;
	}

	function authorityOf(workspaceId: string): number {
		return authorityEpochs.current.get(workspaceId) ?? 0;
	}

	function invalidate(workspaceId: string): void {
		epochs.current.set(workspaceId, epochOf(workspaceId) + 1);
	}

	/** Central answered `notMember`: the caller is hidden from it (`loseWorkspace`). */
	function hideWorkspace(workspaceId: string): boolean {
		answerCallerMembership(workspaceId, 'notMember');
		return loseWorkspace(workspaceId);
	}

	/**
	 * The caller is no longer a member: the roster, join requests and controls go at once, and a new
	 * epoch and session outdate everything in flight for it (reads, writes, approvals, step-ups).
	 */
	function loseWorkspace(workspaceId: string): boolean {
		invalidate(workspaceId);
		readGeneration.current += 1;
		if (!isOpenOn(workspaceId)) return false;
		// R8: a non-owner may no longer see this workspace at all, not even its name in a sheet; the
		// page's status line says why. Closing also dismisses a step-up showing for its write.
		if (!props.canJoinAsOwner) {
			closeSheet();
			props.cancelSecondFactor?.();
			return false;
		}
		const previousSession = sheet.current?.session;
		sessions.current += 1;
		sheet.current = { workspaceId, session: sessions.current };
		if (previousSession !== undefined) {
			dispatchSync({ kind: 'authority-lost', session: previousSession });
		}
		setMembers((current) =>
			current?.workspaceId === workspaceId
				? {
						...current,
						records: [],
						next: null,
						loading: false,
						loadingMore: false,
						loadError: null,
					}
				: current,
		);
		setRefusal('NotMember');
		joinRequests.reset();
		// A step-up already showing for this sheet's write is dismissed: it settles `false`, no retry.
		props.cancelSecondFactor?.();
		return true;
	}

	/**
	 * Central answered `notWorkspaceManager` (to a member write or a join-request call): still a
	 * member, so the roster and Leave stay, but the manager-only controls and the private join
	 * requests go. Nothing sent as a manager may ask for a step-up or retry, and a prompt already
	 * showing is dismissed.
	 */
	function demoteFromManager(workspaceId: string): void {
		revokeManagerAuthority(workspaceId);
		answerNoLongerManager(workspaceId);
	}

	function revokeManagerAuthority(workspaceId: string): void {
		authorityEpochs.current.set(workspaceId, authorityOf(workspaceId) + 1);
		if (isOpenOn(workspaceId)) {
			props.cancelSecondFactor?.();
			joinRequests.reset();
		}
	}

	/** A listing that says the caller lost a membership or a manager's role acts as an answer does. */
	function applyDirectorySnapshot(snapshot: DirectorySnapshot): void {
		applyMembershipChanges(applyDirectory(snapshot));
	}

	function applyMembershipChanges(changes: ReturnType<typeof applyDirectory>): void {
		for (const { workspaceId, before, after } of changes) {
			if (isActiveCallerMembership(before) && !isActiveCallerMembership(after)) {
				// A non-owner's sheet closes (R8); the page says why, as for a `notMember` answer.
				const wasOpen = isOpenOn(workspaceId);
				if (!loseWorkspace(workspaceId) && wasOpen)
					onStatus(mapWorkspaceMembershipRefusalMessage({ kind: 'notMember' }), 'destructive');
			} else if (before === 'activeManager') revokeManagerAuthority(workspaceId);
		}
	}

	/**
	 * A refusal in the sheet's own words while its sheet is still open, otherwise on the page's
	 * status line; never in another workspace's sheet (`notMember` banners via `hideWorkspace`).
	 */
	function showRefusal(
		workspaceId: string,
		started: SheetSession | null,
		reason: WorkspaceMembershipRefusal,
	): void {
		const fromOpenSheet = isCurrent(started);
		if (reason.kind === 'notMember') {
			if (!hideWorkspace(workspaceId))
				onStatus(mapWorkspaceMembershipRefusalMessage(reason), 'destructive');
			return;
		}
		if (reason.kind === 'notWorkspaceManager') demoteFromManager(workspaceId);
		const sheetRefusal = fromOpenSheet ? sheetRefusalOf(reason) : null;
		if (sheetRefusal !== null) setRefusal(sheetRefusal);
		else onStatus(mapWorkspaceMembershipRefusalMessage(reason), 'destructive');
	}

	/**
	 * Settles one write. A commit reconciles the same workspace's sheet open now (even reopened)
	 * unless it was invalidated since; a `left` closes that workspace's sheet, never another's.
	 */
	function applyWrite(
		workspaceId: string,
		started: SheetSession | null,
		startedEpoch: number,
		operation: MemberWriteOperation,
		outcome: WorkspaceCallOutcome<WorkspaceMembershipReply>,
	): void {
		if (!mounted.current) return;
		if (outcome.kind !== 'answered') {
			onStatus(
				outcome.kind === 'unavailable' ? unavailableWords : notConfirmedWords,
				'destructive',
			);
			return;
		}
		const reply = outcome.reply;
		if (reply.result === 'refused') {
			showRefusal(workspaceId, started, reply.reason);
			return;
		}
		if (reply.result === 'membersPage') return;
		readGeneration.current += 1;
		const stillVisible = epochOf(workspaceId) === startedEpoch;
		const reconcile = stillVisible && isOpenOn(workspaceId);
		switch (reply.result) {
			case 'member': {
				// A self-join always answers with the caller's own record, even before the page
				// knows the viewer's person ID.
				const joinedAsOwner = operation === 'joinWorkspaceAsOwner';
				if (stillVisible && (joinedAsOwner || reply.membership.personId === props.viewerPersonId))
					answerCallerMembership(workspaceId, callerMembershipForRole(reply.membership.role));
				if (reconcile)
					setMembers((current) =>
						current?.workspaceId === workspaceId
							? { ...current, records: upsertMemberRecord(current.records, reply.membership) }
							: current,
					);
				onStatus(joinedAsOwner ? 'You joined the workspace.' : 'Membership saved.', 'info');
				return;
			}
			case 'removed':
				if (reconcile)
					setMembers((current) =>
						current?.workspaceId === workspaceId
							? { ...current, records: withoutMemberRecord(current.records, reply.personId) }
							: current,
					);
				onStatus('Member removed.', 'info');
				return;
			case 'left':
				invalidate(workspaceId);
				answerCallerMembership(workspaceId, 'notMember');
				// Closes this workspace's sheet, even one reopened since; never another workspace's.
				if (isOpenOn(workspaceId)) closeSheet();
				onStatus('You left the workspace.', 'info');
				return;
			default:
				reply satisfies never;
		}
	}

	/** One write: the intent's kept operation ID, or a fresh one that is kept until answered. */
	async function write(
		workspaceId: string,
		intent: readonly [MemberWriteOperation, ...string[]],
		send: MemberWrite,
	): Promise<void> {
		const started = sessionFor(workspaceId);
		const startedEpoch = epochOf(workspaceId);
		const startedAuthority = authorityOf(workspaceId);
		// Still wanted while the page is mounted, its sheet (if any) is open and its workspace was
		// not hidden, left or demoted from since: otherwise no step-up prompt, and no retry once the
		// link renewed.
		const stillWanted = (): boolean =>
			mounted.current &&
			(started === null || isCurrent(started)) &&
			epochOf(workspaceId) === startedEpoch &&
			authorityOf(workspaceId) === startedAuthority;
		const confirm: ConfirmSecondFactor = async (): Promise<boolean> =>
			stillWanted() ? confirmSecondFactor() : false;
		const key = JSON.stringify(intent);
		const operationId = unansweredOperations.current.get(key) ?? nextId();
		unansweredOperations.current.set(key, operationId);
		setRefusal(null);
		setBusy(true);
		let outcome: WorkspaceCallOutcome<WorkspaceMembershipReply>;
		try {
			outcome = await send(operationId, confirm, stillWanted);
		} catch {
			outcome = { kind: 'unavailable' };
		}
		if (outcome.kind !== 'unavailable') unansweredOperations.current.delete(key);
		if (mounted.current) setBusy(false);
		applyWrite(workspaceId, started, startedEpoch, intent[0], outcome);
	}

	/**
	 * One members page. An answer for an earlier opening is dropped; one that a committed write
	 * overtook may predate it, so the list is read again from the start instead.
	 */
	async function loadMembers(workspaceId: string, after: MembershipCursor | null): Promise<void> {
		const started = sessionFor(workspaceId);
		if (client === null || started === null) return;
		const generation = readGeneration.current;
		const refreshEpoch = liveRefreshEpoch.current;
		const startedEpoch = epochOf(workspaceId);
		const page = await client
			.listMembers({ operation: 'listMembers', workspaceId, after, limit: 100 })
			.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }));
		if (!mounted.current || !isCurrent(started)) return;
		// Hidden or left since: never repopulate, and never read again on its behalf.
		if (epochOf(workspaceId) !== startedEpoch) return;
		// A live refresh already applied newer rows while this initial/load-more read was in flight.
		if (liveRefreshEpoch.current !== refreshEpoch) {
			if (
				page.kind === 'answered' &&
				page.reply.result === 'refused' &&
				page.reply.reason.kind === 'notMember'
			)
				showRefusal(workspaceId, started, page.reply.reason);
			return;
		}
		if (generation !== readGeneration.current) {
			if (after !== null) dispatchSync({ kind: 'load-more-failed', session: started.session });
			void loadMembers(workspaceId, null);
			return;
		}
		// A failed read says why in the sheet, never as an empty roster.
		const failed = (loadError: string): void => {
			if (after !== null) dispatchSync({ kind: 'load-more-failed', session: started.session });
			setMembers((current) =>
				current === null ? current : { ...current, loading: false, loadingMore: false, loadError },
			);
		};
		if (page.kind === 'unavailable') {
			failed(unavailableWords);
			return;
		}
		const reply = page.reply;
		if (reply.result === 'refused') {
			if (after !== null) dispatchSync({ kind: 'load-more-failed', session: started.session });
			// `notMember` hides the workspace (its own banner); any other refusal fails the read.
			if (reply.reason.kind === 'notMember') showRefusal(workspaceId, started, reply.reason);
			else failed(mapWorkspaceMembershipRefusalMessage(reply.reason));
			return;
		}
		if (reply.result !== 'membersPage') {
			if (after !== null) dispatchSync({ kind: 'load-more-failed', session: started.session });
			return;
		}
		if (after !== null) dispatchSync({ kind: 'page-loaded', session: started.session });
		setMembers((current) =>
			current === null
				? current
				: {
						...current,
						// A later page may repeat a member a committed write already shows: one row each.
						records:
							after === null ? reply.members : appendMemberPage(current.records, reply.members),
						next: reply.next,
						loading: false,
						loadingMore: false,
						loadError: null,
					},
		);
	}

	async function refreshMembers(
		target: { readonly workspaceId: string; readonly session: number },
		retried = false,
	): Promise<void> {
		if (client === null) return;
		const started: SheetSession = { workspaceId: target.workspaceId, session: target.session };
		const startedEpoch = epochOf(target.workspaceId);
		const generation = readGeneration.current;
		const stillCurrent = (): boolean =>
			mounted.current && isCurrent(started) && epochOf(target.workspaceId) === startedEpoch;
		if (!stillCurrent()) return;
		dispatchSync({ kind: 'start-refresh', session: target.session });
		const result = await readMembersPages({
			client,
			workspaceId: target.workspaceId,
			targetPages: () => targetPagesForGovernanceRefresh(syncStateRef.current),
			stillCurrent,
			generationMatches: () => generation === readGeneration.current,
		});
		if (!stillCurrent()) return;
		switch (result.kind) {
			case 'aborted':
				return;
			case 'stale-generation':
				if (!retried) {
					await refreshMembers(target, true);
					return;
				}
				dispatchSync({ kind: 'refresh-failed', session: target.session });
				return;
			case 'unavailable':
				dispatchSync({ kind: 'refresh-failed', session: target.session });
				throw new Error(unavailableWords);
			case 'refused':
				if (result.reason.kind === 'notMember') {
					dispatchSync({ kind: 'authority-lost', session: target.session });
					showRefusal(target.workspaceId, started, result.reason);
					return;
				}
				dispatchSync({ kind: 'refresh-failed', session: target.session });
				{
					const message = mapWorkspaceMembershipRefusalMessage(result.reason);
					lastLiveLoadErrorRef.current = message;
					setMembers((current) =>
						current?.workspaceId === target.workspaceId
							? {
									...current,
									records: [],
									next: null,
									loading: false,
									loadingMore: false,
									loadError: message,
								}
							: current,
					);
				}
				showRefusal(target.workspaceId, started, result.reason);
				return;
			case 'loaded':
				liveRefreshEpoch.current += 1;
				clearLastLiveLoadError();
				dispatchSync({
					kind: 'refresh-succeeded',
					session: target.session,
					loadedPages: result.loadedPages,
				});
				setMembers((current) =>
					current?.workspaceId === target.workspaceId
						? {
								...current,
								records: result.records,
								next: result.next,
								loading: false,
								loadingMore: false,
								loadError: null,
							}
						: current,
				);
				return;
			default:
				result satisfies never;
		}
	}

	useWorkspaceGovernanceLiveObserver({
		store: props.store,
		call: 'workspaceMembership',
		operation: 'listMembers',
		syncState,
		active: client !== null && members !== null && refusal !== 'NotMember',
		onRefresh: refreshMembers,
		onEvicted: ({ workspaceId, session }): void => {
			if (!mounted.current || !isCurrent({ workspaceId, session })) return;
			liveRefreshEpoch.current += 1;
			setMembers((current) =>
				current?.workspaceId === workspaceId
					? {
							...current,
							records: [],
							next: null,
							loading: false,
							loadingMore: false,
							loadError: 'Switchboard could not load this information. Refresh to try again.',
						}
					: current,
			);
		},
	});

	function openMembers(workspaceId: string): void {
		sessions.current += 1;
		readGeneration.current += 1;
		clearLastLiveLoadError();
		const session = sessions.current;
		sheet.current = { workspaceId, session };
		dispatchSync({ kind: 'open', workspaceId, session, openedAtMs: now() });
		setRefusal(null);
		setMembers({
			workspaceId,
			records: [],
			next: null,
			loading: true,
			loadingMore: false,
			loadError: null,
		});
		void loadMembers(workspaceId, null);
		if (callerMemberships.get(workspaceId) === 'activeManager') joinRequests.load(workspaceId);
		else joinRequests.reset();
	}

	function closeSheet(): void {
		sheet.current = null;
		readGeneration.current += 1;
		clearLastLiveLoadError();
		dispatchSync({ kind: 'close' });
		setMembers(null);
		setRefusal(null);
		joinRequests.reset();
	}

	async function joinAsOwner(workspaceId: string): Promise<void> {
		if (client === null) return;
		setJoiningWorkspaceId(workspaceId);
		await write(
			workspaceId,
			['joinWorkspaceAsOwner', workspaceId],
			(operationId, confirm, shouldContinue) =>
				client.joinWorkspaceAsOwner(
					{ operation: 'joinWorkspaceAsOwner', operationId, workspaceId },
					confirm,
					shouldContinue,
				),
		);
		if (mounted.current) setJoiningWorkspaceId(null);
	}

	// The page decides Org Owner standing; its self-join capability (R6) is that standing here.
	// Memoized, so the page can tell its shell only when the visible list really changed.
	const visibleWorkspaces = useMemo(
		() =>
			visibleWorkspacesOf({
				workspaces: props.workspaces,
				callerMemberships,
				callerIsOrganizationOwner: props.canJoinAsOwner,
			}),
		[props.workspaces, callerMemberships, props.canJoinAsOwner],
	);
	const hiddenWorkspaceIds = useMemo(
		() =>
			hiddenWorkspaceIdsOf({
				callerMemberships,
				callerIsOrganizationOwner: props.canJoinAsOwner,
			}),
		[callerMemberships, props.canJoinAsOwner],
	);
	const always = {
		visibleWorkspaces,
		hiddenWorkspaceIds,
		joinRequests: joinRequests.view,
		applyDirectorySnapshot,
		applyDirectoryPage: (snapshot: DirectorySnapshot): void =>
			applyMembershipChanges(applyDirectoryPage(snapshot)),
	};
	if (client === null) return { ...always, panelProps: {}, membersSheetOpen: false };
	const membershipClient = client;

	/** The sheet's actions for one workspace: every write keeps its intent's operation ID. */
	function sheetActions(workspaceId: string): MembersSheetActions {
		// Built when the person acts, never while rendering: `write` reads the controller's refs.
		const writes = (): ReturnType<typeof memberWriteActions> =>
			memberWriteActions({ workspaceId, client: membershipClient, write });
		return {
			close: (): void => {
				closeSheet();
				props.cancelSecondFactor?.();
			},
			loadMore: (after): void => {
				const started = sessionFor(workspaceId);
				if (started !== null) dispatchSync({ kind: 'load-more-started', session: started.session });
				setMembers((current) =>
					current === null ? current : { ...current, loadingMore: true, loadError: null },
				);
				void loadMembers(workspaceId, after);
			},
			addMember: (personId, role): void => {
				writes().addMember(personId, role);
			},
			changeRole: (personId, role): void => {
				writes().changeRole(personId, role);
			},
			remove: (personId): void => {
				writes().remove(personId);
			},
			leave: (): void => {
				writes().leave();
			},
		};
	}

	return {
		panelProps: {
			membershipStatus: membershipStatusByWorkspace({
				workspaces: props.workspaces,
				callerMemberships,
				canJoinAsOwner: props.canJoinAsOwner,
			}),
			onOpenMembers: openMembers,
			onJoinWorkspaceAsOwner: (workspaceId: string): void => {
				void joinAsOwner(workspaceId);
			},
			joiningWorkspaceId,
			membersSheetSlot:
				members === null ? undefined : (
					<WorkspaceMembersSheetBinding
						view={members}
						workspace={props.workspaces.find(
							(workspace) => workspace.workspaceId === members.workspaceId,
						)}
						joinRequests={props.joinRequestPort === undefined ? undefined : joinRequests.view}
						callerMembership={callerMemberships.get(members.workspaceId)}
						viewerPersonId={props.viewerPersonId}
						describePerson={props.describePerson}
						addMemberCandidates={props.addMemberCandidates}
						lookupAddMemberCandidate={props.lookupAddMemberCandidate}
						busy={busy}
						refusal={refusal}
						stepUpSlot={props.stepUpSlot}
						actions={sheetActions(members.workspaceId)}
					/>
				),
		},
		...always,
		membersSheetOpen: members !== null,
	};
}
