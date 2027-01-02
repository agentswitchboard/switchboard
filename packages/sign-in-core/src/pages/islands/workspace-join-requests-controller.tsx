/** @jsxImportSource react */
import { describeSupersededJoinRequest } from '@agent-collaboration/switchboard-auth-ui/admin';
import { useMemo, useState, useRef } from 'react';

import {
	createWorkspaceJoinRequestClient,
	mapWorkspaceJoinRequestRefusalMessage,
	type ConfirmSecondFactor,
	type WorkspaceCallOutcome,
	type WorkspaceJoinRequestClient,
	type WorkspaceJoinRequestPort,
} from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceJoinRequestRecord,
	WorkspaceJoinRequestRefusal,
	WorkspaceJoinRequestReply,
	WorkspaceMemberRecord,
} from '#sign-in-core/person-link/workspace-membership-wire';

import { useMountedRef } from './island-subscriptions';
import {
	initialGovernanceSheetSyncState,
	readJoinRequestsPages,
	reduceGovernanceSheetSyncState,
	targetPagesForGovernanceRefresh,
	useWorkspaceGovernanceLiveObserver,
	type GovernanceSheetSyncEvent,
	type GovernanceSheetSyncState,
} from './live-sync/workspace-governance-live-observers';
import type { PersonLinkStore } from './person-link-store';

export type WorkspaceMembersStatusTone = 'info' | 'destructive';

type WorkspaceJoinRequestCursor = Extract<
	WorkspaceJoinRequestReply,
	{ readonly result: 'workspaceRequestsPage' }
>['next'];

/** The open workspace's join requests, as an active Workspace Manager sees them. */
export interface WorkspaceJoinRequestsView {
	readonly requests: readonly WorkspaceJoinRequestRecord[];
	readonly loading: boolean;
	readonly loadingMore: boolean;
	/** True while central named a next page (`nextJoinRequestsCursor`). */
	readonly hasMore: boolean;
	readonly next: WorkspaceJoinRequestCursor;
	/** Why the last listing failed; never shown as an empty list. */
	readonly loadError: string | null;
	/** What the last decision in this opening came to, in words (also on the page's status line). */
	readonly statusMessage: string | null;
	/** Requests whose decision is in flight: their Approve and Decline are disabled. */
	readonly busyRequestIds: ReadonlySet<string>;
	/** Lists the next page and appends its requests, skipping any already shown. */
	readonly loadMore: () => void;
	readonly decide: (joinRequestId: string, decision: 'approve' | 'decline') => void;
}

export interface WorkspaceJoinRequestsController {
	readonly view: WorkspaceJoinRequestsView;
	/** Lists the workspace's join requests; only for an active Workspace Manager. */
	readonly load: (workspaceId: string) => void;
	readonly reset: () => void;
}

interface JoinRequestsState {
	readonly requests: readonly WorkspaceJoinRequestRecord[];
	readonly next: WorkspaceJoinRequestCursor;
	readonly loading: boolean;
	readonly loadingMore: boolean;
	readonly loadError: string | null;
	readonly statusMessage: string | null;
	readonly busyRequestIds: ReadonlySet<string>;
}

/** One opening of a workspace's join requests; a new opening or a reset ends it. */
interface JoinRequestsScope {
	readonly workspaceId: string;
	readonly session: number;
}

const emptyState: JoinRequestsState = {
	requests: [],
	next: null,
	loading: false,
	loadingMore: false,
	loadError: null,
	statusMessage: null,
	busyRequestIds: new Set(),
};

function withBusy(
	busy: ReadonlySet<string>,
	joinRequestId: string,
	inFlight: boolean,
): ReadonlySet<string> {
	const next = new Set(busy);
	if (inFlight) next.add(joinRequestId);
	else next.delete(joinRequestId);
	return next;
}
const unavailableWords = 'Switchboard is unavailable. Try again.';
const notConfirmedWords = 'Not confirmed; nothing was changed.';

/**
 * What central committed, in words, judged by the request's settled state and never by the
 * decision the manager asked for: an approval can end `declined` when the requester's standing
 * changed before it committed (then central answers `membership: null`).
 */
export function describeJoinRequestSettlement(
	settled: WorkspaceJoinRequestRecord,
	requested: 'approve' | 'decline',
): { readonly message: string; readonly tone: WorkspaceMembersStatusTone } {
	switch (settled.state) {
		case 'approved':
			return { message: 'Join request approved.', tone: 'info' };
		case 'declined':
			return {
				message:
					settled.resolutionReason === 'requesterStandingChanged'
						? 'Join request declined — requester standing changed.'
						: 'Join request declined.',
				tone: requested === 'decline' ? 'info' : 'destructive',
			};
		case 'withdrawn':
			return { message: 'The requester withdrew this join request.', tone: 'destructive' };
		case 'expired':
			return { message: 'This join request expired before it was decided.', tone: 'destructive' };
		case 'superseded':
			return {
				message: describeSupersededJoinRequest(settled.resolutionReason),
				tone: 'destructive',
			};
		case 'pending':
			return { message: 'This join request is still waiting.', tone: 'destructive' };
		default:
			return settled.state satisfies never;
	}
}

function withoutDuplicates(
	requests: readonly WorkspaceJoinRequestRecord[],
): readonly WorkspaceJoinRequestRecord[] {
	const seen = new Set<string>();
	return requests.filter((request) => {
		if (seen.has(request.joinRequestId)) return false;
		seen.add(request.joinRequestId);
		return true;
	});
}

/**
 * Join requests for the workspace whose members sheet is open: listing them page by page and
 * deciding one (step-up gated). A read answered after the sheet reopened, or after a decision
 * committed, is dropped; a decision whose reply was lost keeps its operation ID for the same retry.
 */
export function useWorkspaceJoinRequests(props: {
	readonly store?: PersonLinkStore | null;
	readonly now?: () => number;
	readonly liveActive?: boolean;
	readonly joinRequestPort: WorkspaceJoinRequestPort | undefined;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
	readonly onStatus: (message: string, tone: WorkspaceMembersStatusTone) => void;
	readonly onClearStatus?: (message: string) => void;
	/**
	 * An approval's new membership, so the members list shows the requester. `startedEpoch` is the
	 * workspace's invalidation epoch when the decision was sent; a later `notMember` outdates it.
	 */
	readonly onMembershipAdded: (
		workspaceId: string,
		membership: WorkspaceMemberRecord,
		startedEpoch: number,
	) => void;
	/** Central answered `notMember`: the caller can no longer see this workspace at all. */
	readonly onWorkspaceHidden: (workspaceId: string) => void;
	/** Central answered `notWorkspaceManager`: the caller is still a member, but no longer manages. */
	readonly onDemotedFromManager: (workspaceId: string) => void;
	/** The workspace's current invalidation epoch, owned by the members controller. */
	readonly workspaceEpoch: (workspaceId: string) => number;
	/** The caller's manager-authority epoch for the workspace, bumped when central demotes them. */
	readonly managerAuthority: (workspaceId: string) => number;
}): WorkspaceJoinRequestsController {
	const { joinRequestPort, confirmSecondFactor, nextId, onStatus } = props;
	const client = useMemo(
		(): WorkspaceJoinRequestClient | null =>
			joinRequestPort === undefined ? null : createWorkspaceJoinRequestClient(joinRequestPort),
		[joinRequestPort],
	);
	const [state, setState] = useState<JoinRequestsState>(emptyState);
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
	const scope = useRef<JoinRequestsScope | null>(null);
	const sessions = useRef(0);
	/** Bumped by every opening, reset and committed decision; a read from before is stale. */
	const readGeneration = useRef(0);
	/** Bumped when a live refresh applies fresh rows; an older imperative read must not overwrite it. */
	const liveRefreshEpoch = useRef(0);
	const lastLiveLoadErrorRef = useRef<string | null>(null);
	const unansweredDecisions = useRef(new Map<string, string>());
	/**
	 * Every request a decision settled, by its (globally unique) ID. A page read before that
	 * decision committed may still list it as pending; it is shown settled instead. Kept for the
	 * page's lifetime, so closing and reopening a sheet keeps it; the page remounts per organization.
	 */
	const settledById = useRef(new Map<string, WorkspaceJoinRequestRecord>());

	function clearLastLiveLoadError(): void {
		if (lastLiveLoadErrorRef.current === null) return;
		props.onClearStatus?.(lastLiveLoadErrorRef.current);
		lastLiveLoadErrorRef.current = null;
	}

	function isCurrent(target: JoinRequestsScope): boolean {
		return scope.current?.session === target.session;
	}

	/** Words on the page's status line, and in the section too while its opening is current. */
	function say(target: JoinRequestsScope, message: string, tone: WorkspaceMembersStatusTone): void {
		onStatus(message, tone);
		if (isCurrent(target)) setState((current) => ({ ...current, statusMessage: message }));
	}

	function refused(target: JoinRequestsScope, reason: WorkspaceJoinRequestRefusal): void {
		if (reason.kind === 'notMember') {
			dispatchSync({ kind: 'authority-lost', session: target.session });
			props.onWorkspaceHidden(target.workspaceId);
		}
		if (reason.kind === 'notWorkspaceManager') {
			dispatchSync({ kind: 'authority-lost', session: target.session });
			// No longer a manager here: the private requests and their cursor go at once (and reads
			// still in flight are dropped), while ordinary membership stays.
			if (scope.current?.workspaceId === target.workspaceId) {
				readGeneration.current += 1;
				setState(emptyState);
			}
			props.onDemotedFromManager(target.workspaceId);
		}
		say(target, mapWorkspaceJoinRequestRefusalMessage(reason), 'destructive');
	}

	async function fetchPage(
		target: JoinRequestsScope,
		after: WorkspaceJoinRequestCursor,
	): Promise<void> {
		if (client === null) return;
		const generation = readGeneration.current;
		const refreshEpoch = liveRefreshEpoch.current;
		const page = await client
			.listWorkspaceJoinRequests({
				operation: 'listWorkspaceJoinRequests',
				workspaceId: target.workspaceId,
				after,
				limit: 100,
			})
			.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }));
		if (!mounted.current || !isCurrent(target)) return;
		if (liveRefreshEpoch.current !== refreshEpoch) {
			if (
				page.kind === 'answered' &&
				page.reply.result === 'refused' &&
				(page.reply.reason.kind === 'notMember' || page.reply.reason.kind === 'notWorkspaceManager')
			)
				refused(target, page.reply.reason);
			return;
		}
		if (generation !== readGeneration.current) {
			if (after !== null) dispatchSync({ kind: 'load-more-failed', session: target.session });
			// A decision committed while this page was in flight: its rows are stale, so what is shown
			// stays. An authority refusal is not stale, though: it still hides or demotes at once.
			setState((current) => ({ ...current, loading: false, loadingMore: false }));
			if (
				page.kind === 'answered' &&
				page.reply.result === 'refused' &&
				(page.reply.reason.kind === 'notMember' || page.reply.reason.kind === 'notWorkspaceManager')
			)
				refused(target, page.reply.reason);
			return;
		}
		if (page.kind === 'answered' && page.reply.result === 'workspaceRequestsPage') {
			const reply = page.reply;
			// A page never reverts a request a decision already settled.
			const listed = reply.requests.map(
				(request) => settledById.current.get(request.joinRequestId) ?? request,
			);
			if (after !== null) dispatchSync({ kind: 'page-loaded', session: target.session });
			setState((current) => ({
				...current,
				requests: after === null ? listed : withoutDuplicates([...current.requests, ...listed]),
				next: reply.next,
				loading: false,
				loadingMore: false,
				loadError: null,
			}));
			return;
		}
		if (after !== null) dispatchSync({ kind: 'load-more-failed', session: target.session });
		// A failed listing says why in the section, never as an empty list.
		const loadError =
			page.kind === 'unavailable'
				? unavailableWords
				: page.reply.result === 'refused'
					? mapWorkspaceJoinRequestRefusalMessage(page.reply.reason)
					: unavailableWords;
		setState((current) => ({ ...current, loading: false, loadingMore: false, loadError }));
		if (page.kind === 'unavailable') onStatus(unavailableWords, 'destructive');
		else if (page.reply.result === 'refused') refused(target, page.reply.reason);
	}

	async function refreshJoinRequests(
		targetInput: { readonly workspaceId: string; readonly session: number },
		retried = false,
	): Promise<void> {
		if (client === null) return;
		const target: JoinRequestsScope = {
			workspaceId: targetInput.workspaceId,
			session: targetInput.session,
		};
		const generation = readGeneration.current;
		const stillCurrent = (): boolean => mounted.current && isCurrent(target);
		if (!stillCurrent()) return;
		dispatchSync({ kind: 'start-refresh', session: target.session });
		const result = await readJoinRequestsPages({
			client,
			workspaceId: target.workspaceId,
			targetPages: () => targetPagesForGovernanceRefresh(syncStateRef.current),
			settledById: settledById.current,
			stillCurrent,
			generationMatches: () => generation === readGeneration.current,
		});
		if (!stillCurrent()) return;
		switch (result.kind) {
			case 'aborted':
				return;
			case 'stale-generation':
				if (!retried) {
					await refreshJoinRequests(targetInput, true);
					return;
				}
				dispatchSync({ kind: 'refresh-failed', session: target.session });
				return;
			case 'unavailable':
				dispatchSync({ kind: 'refresh-failed', session: target.session });
				throw new Error(unavailableWords);
			case 'refused': {
				const structural =
					result.reason.kind === 'notMember' || result.reason.kind === 'notWorkspaceManager';
				dispatchSync({
					kind: structural ? 'authority-lost' : 'refresh-failed',
					session: target.session,
				});
				if (structural) {
					setState(emptyState);
					refused(target, result.reason);
				} else {
					const message = mapWorkspaceJoinRequestRefusalMessage(result.reason);
					lastLiveLoadErrorRef.current = message;
					setState((current) => ({
						...current,
						requests: [],
						next: null,
						loading: false,
						loadingMore: false,
						loadError: message,
						statusMessage: null,
					}));
					onStatus(message, 'destructive');
				}
				return;
			}
			case 'loaded':
				liveRefreshEpoch.current += 1;
				clearLastLiveLoadError();
				dispatchSync({
					kind: 'refresh-succeeded',
					session: target.session,
					loadedPages: result.loadedPages,
				});
				setState((current) => ({
					...current,
					requests: result.requests,
					next: result.next,
					loading: false,
					loadingMore: false,
					loadError: null,
					statusMessage:
						current.loadError !== null && current.statusMessage === current.loadError
							? null
							: current.statusMessage,
				}));
				return;
			default:
				result satisfies never;
		}
	}

	useWorkspaceGovernanceLiveObserver({
		store: props.store,
		call: 'workspaceJoinRequest',
		operation: 'listWorkspaceJoinRequests',
		syncState,
		active: props.liveActive !== false && client !== null,
		onRefresh: refreshJoinRequests,
		onEvicted: ({ workspaceId, session }): void => {
			if (!mounted.current || !isCurrent({ workspaceId, session })) return;
			liveRefreshEpoch.current += 1;
			setState((current) => ({
				...current,
				requests: [],
				next: null,
				loading: false,
				loadingMore: false,
				loadError: 'Switchboard could not load this information. Refresh to try again.',
			}));
		},
	});

	function load(workspaceId: string): void {
		sessions.current += 1;
		readGeneration.current += 1;
		clearLastLiveLoadError();
		const target = { workspaceId, session: sessions.current };
		scope.current = target;
		if (client === null) {
			dispatchSync({ kind: 'close' });
			return;
		}
		dispatchSync({ kind: 'open', workspaceId, session: target.session, openedAtMs: now() });
		setState({ ...emptyState, loading: true });
		void fetchPage(target, null);
	}

	function loadMore(): void {
		const target = scope.current;
		if (target === null || state.next === null || state.loading || state.loadingMore) return;
		dispatchSync({ kind: 'load-more-started', session: target.session });
		setState((current) => ({ ...current, loadingMore: true, loadError: null }));
		void fetchPage(target, state.next);
	}

	async function decide(joinRequestId: string, decision: 'approve' | 'decline'): Promise<void> {
		const target = scope.current;
		if (client === null || target === null) return;
		const workspaceId = target.workspaceId;
		const startedEpoch = props.workspaceEpoch(workspaceId);
		const intent = JSON.stringify([workspaceId, joinRequestId, decision]);
		const operationId = unansweredDecisions.current.get(intent) ?? nextId();
		unansweredDecisions.current.set(intent, operationId);
		const startedAuthority = props.managerAuthority(workspaceId);
		// Still wanted only while the page is mounted, its sheet is open, its workspace was not hidden
		// and the caller still manages it.
		const stillWanted = (): boolean =>
			mounted.current &&
			isCurrent(target) &&
			props.workspaceEpoch(workspaceId) === startedEpoch &&
			props.managerAuthority(workspaceId) === startedAuthority;
		if (state.busyRequestIds.has(joinRequestId)) return;
		setState((current) => ({
			...current,
			statusMessage: null,
			busyRequestIds: withBusy(current.busyRequestIds, joinRequestId, true),
		}));
		let outcome: WorkspaceCallOutcome<WorkspaceJoinRequestReply>;
		try {
			outcome = await client.decideJoinRequest(
				{ operation: 'decideJoinRequest', operationId, workspaceId, joinRequestId, decision },
				// A step-up asked for after its sheet closed is declined at once: no prompt, no retry.
				async (): Promise<boolean> => (stillWanted() ? confirmSecondFactor() : false),
				stillWanted,
			);
		} catch {
			outcome = { kind: 'unavailable' };
		}
		if (outcome.kind !== 'unavailable') unansweredDecisions.current.delete(intent);
		if (!mounted.current) return;
		setState((current) => ({
			...current,
			busyRequestIds: withBusy(current.busyRequestIds, joinRequestId, false),
		}));
		if (outcome.kind !== 'answered') {
			say(
				target,
				outcome.kind === 'unavailable' ? unavailableWords : notConfirmedWords,
				'destructive',
			);
			return;
		}
		const reply = outcome.reply;
		if (reply.result === 'refused') {
			refused(target, reply.reason);
			return;
		}
		if (reply.result !== 'decided') return;
		// Outdates only reads of the opening it was decided in. A reopened sheet of the same
		// workspace keeps its in-flight page and gets the settled request in place; another
		// workspace's list is never touched.
		if (isCurrent(target)) readGeneration.current += 1;
		const settled = reply.request;
		settledById.current.set(settled.joinRequestId, settled);
		if (scope.current?.workspaceId === workspaceId)
			setState((current) => ({
				...current,
				requests: current.requests.map((request) =>
					request.joinRequestId === settled.joinRequestId ? settled : request,
				),
			}));
		// Only a committed approval adds a member; a declined settlement never does.
		if (settled.state === 'approved' && reply.membership !== null)
			props.onMembershipAdded(workspaceId, reply.membership, startedEpoch);
		const words = describeJoinRequestSettlement(settled, decision);
		say(target, words.message, words.tone);
	}

	return {
		view: {
			requests: state.requests,
			loading: state.loading,
			loadingMore: state.loadingMore,
			hasMore: state.next !== null,
			next: state.next,
			loadError: state.loadError,
			statusMessage: state.statusMessage,
			busyRequestIds: state.busyRequestIds,
			loadMore,
			decide: (joinRequestId, decision): void => {
				void decide(joinRequestId, decision);
			},
		},
		load,
		reset: (): void => {
			scope.current = null;
			readGeneration.current += 1;
			clearLastLiveLoadError();
			dispatchSync({ kind: 'close' });
			setState(emptyState);
		},
	};
}
