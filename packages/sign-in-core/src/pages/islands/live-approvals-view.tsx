/** @jsxImportSource react */
import {
	ApprovalsWorkbenchPanel,
	ApprovalsWorkbenchStatus,
	LoadMoreSessionApprovals,
	RefreshApprovals,
	type ApprovalsViewMode,
	type ApprovalWorkbenchItem,
	type M2DecideCallRequest,
	type PendingMachineLoginRow,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import {
	createWorkbenchLayoutStore,
	defaultWorkbenchPaneSplit,
} from '@agent-collaboration/switchboard-ui/shell';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
	parseApprovalRequestId,
	approvalsDeeplinkPath,
} from '#sign-in-core/contracts/sign-in-navigation';
import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import {
	AgentPageLocation,
	type PublishedAgentLocation,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	FocusedApprovalPanel,
	type FocusedLiveApprovalRead,
	type SessionJoinApprovalPort,
} from '#sign-in-core/pages/islands/focused-approval-panel';
import { browserLocalStorage } from '#sign-in-core/pages/islands/live-compose-nudge';
import {
	sessionApprovalsUnavailable,
	sessionDecisionConfirmationWords,
	useLiveSessionApprovals,
	type SessionApprovalFactors,
} from '#sign-in-core/pages/islands/live-session-approvals';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';
import {
	loadPersonApprovalsInbox,
	mapM2DecideAnswerToWireAnswer,
	mapWireRequestViewToApprovalRecord,
	readPersonApprovalView,
	settleApprovalRecord,
	settlementOfDecision,
	shownApprovalViews,
	submitPersonApprovalDecision,
	type FocusedApprovalRead,
	type PersonApprovalDecisionOutcome,
	type PersonApprovalSettlement,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export interface LiveApprovalsViewProps {
	readonly canCreateWorkspace?: boolean;
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly personLink: PersonLinkCallPorts;
	readonly sessionApprovalFactors?: SessionApprovalFactors;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly isPhone?: boolean;
	readonly viewMode?: ApprovalsViewMode;
	readonly phoneViewSwitch?: React.ReactNode;
	readonly refreshSlot?: HTMLDivElement | null;
	/** The clock that labels each request's remaining time; injected so tests fix it. */
	readonly now?: () => number;
	/** Central's waiting approvals, so the shell's badge can count them with machine logins. */
	readonly onWaitingCountChange?: (count: number) => void;
	/** `/approvals/<id>` (D118): this approval is focused above the list. */
	readonly focusedApprovalId?: string;
	/** Central's durable `session_join` approvals, once migration 0028's transport is wired. */
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
}

type CentralApprovalsState =
	| { readonly kind: 'loading' }
	| {
			readonly kind: 'loaded';
			readonly views: readonly WireApprovalRequestView[];
			/** Central holds waiting requests beyond the ones listed. */
			readonly hasMoreWaiting: boolean;
			readonly historyFailed: boolean;
	  }
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'unavailable' };

/** The operation ID a request's decision was sent with, kept until central answers it. */
interface RetainedDecision {
	readonly answerKey: string;
	readonly operationId: string;
}

const notPermittedWords = 'You do not have permission to decide approvals in this organization.';
const unavailableWords = 'Approvals are unavailable right now. Refresh to try again.';
const historyUnavailableWords =
	'Older approval history could not be loaded right now. Waiting approvals are still shown.';
export const moreWaitingWords =
	'Showing the newest waiting approvals; more waiting requests remain in Central.';
const unreadAfterDecisionWords =
	'Its latest state could not be read from central. Refresh to try again.';

/** What the person is told when central answered a decision but the request could not be read. */
export function unreadAfterDecisionNotice(outcome: PersonApprovalDecisionOutcome): string {
	return `${decisionOutcomeWords(outcome) ?? 'Your decision was saved.'} ${unreadAfterDecisionWords}`;
}

/** What the person is told about central's answer to their decision, if anything. */
export function decisionOutcomeWords(outcome: PersonApprovalDecisionOutcome): string | null {
	switch (outcome.kind) {
		case 'savedDecision':
			return null;
		case 'alreadyDecided':
			return 'This request was already decided.';
		case 'tooLate':
			return 'This request ended before your decision arrived.';
		case 'invalid':
			return `Central did not accept that answer (${outcome.reason.reason.kind}).`;
		case 'notVisible':
			return 'This request is no longer visible to you.';
		case 'operationConflict':
			return 'That decision conflicts with an earlier one. Choose again.';
		case 'not-permitted':
			return notPermittedWords;
		case 'unavailable':
			return 'Central did not answer. Your decision is safe to send again.';
		default:
			return outcome satisfies never;
	}
}

function withoutRequest(set: ReadonlySet<string>, requestId: string): ReadonlySet<string> {
	const next = new Set(set);
	next.delete(requestId);
	return next;
}

/** Only Central items may enter the agent location. Machine login codes stay in the page. */
function agentItem(item: ApprovalWorkbenchItem): PublishedAgentLocation['visibleItems'][number] {
	return {
		itemKind: 'approval',
		itemId: item.requestId,
		title:
			'offer' in item.request && 'title' in item.request.offer
				? item.request.offer.title
				: item.label,
	};
}

export function LiveApprovalsView(props: LiveApprovalsViewProps): React.ReactElement {
	const { organizationId, personLink, onWaitingCountChange, focusedApprovalId } = props;
	const now = props.now ?? Date.now;
	const [deadlineTick, setDeadlineTick] = React.useState(now);
	React.useEffect(() => {
		const timer = window.setInterval(() => setDeadlineTick(now()), 30_000);
		return (): void => window.clearInterval(timer);
	}, [now]);
	const [central, setCentral] = React.useState<CentralApprovalsState>({ kind: 'loading' });
	const [refreshing, setRefreshing] = React.useState(true);
	const [notice, setNotice] = React.useState<string | null>(null);
	const [busyRequestIds, setBusyRequestIds] = React.useState<ReadonlySet<string>>(new Set());
	// Each request central answered a decision for: it never shows as waiting again, whatever order
	// later reads and refreshes arrive in.
	const [settlements, setSettlements] = React.useState<
		ReadonlyMap<string, PersonApprovalSettlement>
	>(new Map());
	const linkRef = React.useRef<OrganizationAdminLink | null>(null);
	// The focused request as central answered a direct read of it: the authority over any listing
	// row for the same request (`view: null` when it is not visible).
	const [focusedRead, setFocusedRead] = React.useState<FocusedApprovalRead | null>(null);
	// Bumped by Refresh, so the focused panel reads its request from central again too.
	const [focusRefreshToken, setFocusRefreshToken] = React.useState(0);
	const loadGeneration = React.useRef(0);
	const retainedDecisions = React.useRef(new Map<string, RetainedDecision>());
	// Another organization or link starts over: its approvals load afresh, with no notice and no
	// decision in flight. Reset while rendering, so the first paint already shows the reset state.
	const [loadedFor, setLoadedFor] = React.useState({ organizationId, personLink });
	if (loadedFor.organizationId !== organizationId || loadedFor.personLink !== personLink) {
		setLoadedFor({ organizationId, personLink });
		setCentral({ kind: 'loading' });
		setRefreshing(true);
		setNotice(null);
		setBusyRequestIds(new Set());
		setSettlements(new Map());
		setFocusedRead(null);
	}

	const sessionApprovals = useLiveSessionApprovals({
		scope: loadedFor,
		linkRef,
		deadlineTick,
		...(focusedApprovalId === undefined ? {} : { focusedApprovalId }),
		factorsAvailable: props.sessionApprovalFactors !== undefined,
		...(props.sessionApprovalFactors?.confirmPasskey === undefined
			? {}
			: { confirmPasskey: props.sessionApprovalFactors.confirmPasskey }),
	});
	const { reload: reloadSessions, close: closeSessions } = sessionApprovals;

	/** Loads central's approvals on `link`; the caller marks the view as refreshing first. */
	const reload = React.useCallback(
		async (link: OrganizationAdminLink): Promise<void> => {
			loadGeneration.current += 1;
			const generation = loadGeneration.current;
			const currentLoad = (): boolean =>
				generation === loadGeneration.current && linkRef.current === link;
			const providerListing = loadPersonApprovalsInbox({
				link,
				onWaiting: (waiting): void => {
					if (!currentLoad()) return;
					setCentral({
						kind: 'loaded',
						views: waiting.views,
						hasMoreWaiting: waiting.hasMoreWaiting,
						historyFailed: false,
					});
				},
			});
			const sessionListing = reloadSessions(link);
			const loaded = await providerListing;
			if (!currentLoad()) return;
			setCentral((current) => {
				if (loaded.kind !== 'loaded') return loaded;
				if (current.kind !== 'loaded') return current;
				if (loaded.historyFailure !== undefined) return { ...current, historyFailed: true };
				// A decision may already have reread a waiting row while history was in flight.
				const byId = new Map(loaded.views.map((view) => [view.requestId, view]));
				for (const view of current.views) byId.set(view.requestId, view);
				return { ...current, views: [...byId.values()] };
			});
			await sessionListing;
			if (currentLoad()) setRefreshing(false);
		},
		[reloadSessions],
	);

	/**
	 * This organization's link, created on first use. The focused panel's effect runs before this
	 * view's own (children first), so whichever asks first creates it; the effect below closes it.
	 */
	const ensureLink = React.useCallback((): OrganizationAdminLink => {
		const existing = linkRef.current;
		if (existing !== null) return existing;
		const created = createOrganizationAdminLink({ organizationId, ports: personLink });
		linkRef.current = created;
		return created;
	}, [organizationId, personLink]);

	React.useEffect(() => {
		const link = ensureLink();
		retainedDecisions.current.clear();
		void reload(link);
		return (): void => {
			link.close();
			if (linkRef.current === link) linkRef.current = null;
			closeSessions(link);
		};
	}, [ensureLink, reload, closeSessions]);

	/** Reads the focused ID as a live approval on this organization's link; a visible one leads. */
	const readFocusedLiveApproval = React.useCallback(
		async (requestId: string): Promise<FocusedLiveApprovalRead> => {
			const link = ensureLink();
			const read = await readPersonApprovalView({ link, requestId });
			if (linkRef.current !== link) return 'unavailable';
			if (read.kind === 'unavailable') return 'unavailable';
			// Not permitted to see it answers like a missing request: nothing about it is disclosed.
			setFocusedRead({ requestId, view: read.kind === 'visible' ? read.view : null });
			return read.kind === 'visible' ? 'visible' : 'not-visible';
		},
		[ensureLink],
	);

	const views = React.useMemo(
		() =>
			shownApprovalViews({
				listed: central.kind === 'loaded' ? central.views : null,
				focusedRead:
					focusedRead !== null && focusedRead.requestId === focusedApprovalId ? focusedRead : null,
				settlements,
			}),
		[central, settlements, focusedRead, focusedApprovalId],
	);

	const records = React.useMemo(
		() =>
			views === null
				? []
				: views.map((view) => {
						const record = mapWireRequestViewToApprovalRecord(view, deadlineTick);
						const settlement = settlements.get(view.requestId);
						return settlement === undefined || settlement.kind === 'gone'
							? record
							: settleApprovalRecord(record, settlement);
					}),
		[views, settlements, deadlineTick],
	);
	const waitingCount =
		records.filter((record) => record.status === 'waiting').length +
		sessionApprovals.records.filter((record) => record.status === 'waiting').length;
	const slots = useAgentSurfaceWorkbenchSlots();
	const [agentFilter, setAgentFilter] = React.useState<string>();
	const store = React.useMemo(() => {
		const storage = browserLocalStorage();
		return storage === null ? null : createWorkbenchLayoutStore({ storage, organizationId });
	}, [organizationId]);
	const [split, setSplit] = React.useState(() => store?.load() ?? defaultWorkbenchPaneSplit);
	if (loadedFor.organizationId !== organizationId) {
		setSplit(store?.load() ?? defaultWorkbenchPaneSplit);
		setAgentFilter(undefined);
	}
	const deadlines = React.useMemo(() => {
		const map = new Map(views?.map((view) => [view.requestId, Date.parse(view.window.deadline)]));
		if (sessionApprovals.listing.kind === 'loaded')
			for (const approval of sessionApprovals.listing.approvals)
				map.set(approval.approvalId, Date.parse(approval.expiresAt));
		return map;
	}, [views, sessionApprovals.listing]);
	const focusedSession = sessionApprovals.records.some(
		(record) => record.requestId === focusedApprovalId,
	);
	React.useEffect(() => {
		onWaitingCountChange?.(waitingCount);
	}, [waitingCount, onWaitingCountChange]);

	/**
	 * Reads one request's current view into the list: `unread` when central gave no view, and
	 * `superseded` when the page moved to another link meanwhile.
	 */
	async function rereadRequest(
		link: OrganizationAdminLink,
		requestId: string,
	): Promise<'read' | 'unread' | 'superseded'> {
		const read = await readPersonApprovalView({ link, requestId });
		if (linkRef.current !== link) return 'superseded';
		if (read.kind !== 'visible' && read.kind !== 'not-visible') return 'unread';
		if (read.kind === 'not-visible') {
			setSettlements((current) => new Map(current).set(requestId, { kind: 'gone' }));
		}
		// A fresher read of the focused request becomes its authority too.
		setFocusedRead((current) =>
			current?.requestId === requestId
				? { requestId, view: read.kind === 'visible' ? read.view : null }
				: current,
		);
		setCentral((current) => {
			if (current.kind !== 'loaded') return current;
			return {
				...current,
				views:
					read.kind === 'visible'
						? current.views.map((view) => (view.requestId === requestId ? read.view : view))
						: current.views.filter((view) => view.requestId !== requestId),
			};
		});
		return 'read';
	}

	async function decide(request: M2DecideCallRequest): Promise<void> {
		const link = linkRef.current;
		const view = views?.find((candidate) => candidate.requestId === request.requestId);
		if (link === null || view === undefined || busyRequestIds.has(request.requestId)) return;
		const answer = mapM2DecideAnswerToWireAnswer(request.answer, view);
		if (answer === null) {
			setNotice('Central does not offer that answer for this request.');
			return;
		}
		// The same answer after no reply reuses its operation ID, so central returns the retained
		// result instead of deciding twice; a different answer is a new operation.
		const answerKey = JSON.stringify(answer);
		const retained = retainedDecisions.current.get(request.requestId);
		const operationId =
			retained?.answerKey === answerKey ? retained.operationId : request.operationId;
		retainedDecisions.current.set(request.requestId, { answerKey, operationId });
		setNotice(null);
		setBusyRequestIds((current) => new Set(current).add(request.requestId));
		const outcome = await submitPersonApprovalDecision({
			link,
			requestId: request.requestId,
			operationId,
			answer,
		});
		if (linkRef.current !== link) return;
		setBusyRequestIds((current) => withoutRequest(current, request.requestId));
		if (outcome.kind !== 'unavailable') retainedDecisions.current.delete(request.requestId);
		setNotice(decisionOutcomeWords(outcome));
		const settlement = settlementOfDecision(outcome);
		if (settlement === null) return;
		// Settle the request now, before central's fresh view arrives, so it cannot be decided again
		// if that read fails or an older refresh lands after it.
		setSettlements((current) => new Map(current).set(request.requestId, settlement));
		if ((await rereadRequest(link, request.requestId)) === 'unread')
			setNotice(unreadAfterDecisionNotice(outcome));
	}

	const centralWords =
		central.kind === 'not-permitted'
			? notPermittedWords
			: central.kind === 'unavailable'
				? unavailableWords
				: null;
	const sessionsUnavailable = sessionApprovalsUnavailable(sessionApprovals.listing);
	const shownWords =
		sessionApprovals.notice ??
		notice ??
		centralWords ??
		(sessionsUnavailable
			? 'Session approvals are unavailable right now. Refresh to try again.'
			: null);
	const factors = props.sessionApprovalFactors;
	const { confirmation } = sessionApprovals;
	const confirmationWords =
		confirmation === null
			? undefined
			: sessionDecisionConfirmationWords(
					sessionApprovals.records.find((record) => record.requestId === confirmation.approvalId),
					confirmation.decision,
				);

	const refresh = (
		<RefreshApprovals
			refreshing={refreshing}
			onRefresh={(): void => {
				const link = linkRef.current;
				if (link === null) return;
				setNotice(null);
				sessionApprovals.clearNotice();
				setRefreshing(true);
				setFocusRefreshToken((current) => current + 1);
				void reload(link);
			}}
		/>
	);
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col max-sm:fixed max-sm:inset-x-0 max-sm:top-topbar max-sm:bottom-0">
			{props.refreshSlot
				? createPortal(refresh, props.refreshSlot)
				: props.refreshSlot === undefined
					? refresh
					: null}
			<ApprovalsWorkbenchPanel
				key={`${organizationId}:${focusedApprovalId ?? ''}`}
				organizationId={organizationId}
				organizationName={props.organizationName}
				requests={records}
				sessionActions={{
					requests: sessionApprovals.records,
					busyRequestIds: sessionApprovals.busyRequestIds,
					// With a passkey, the card's buttons arm and confirm it themselves.
					stepUpMode: factors?.confirmPasskey === undefined ? 'immediate' : 'armed-passkey',
					pendingDecision: sessionApprovals.pendingDecision,
					onDecide: (requestId, decision): void => {
						setNotice(null);
						void sessionApprovals.decide(requestId, decision);
					},
				}}
				{...(focusedApprovalId === undefined ? {} : { focusedRequestId: focusedApprovalId })}
				nextOperationId={personLink.nextId}
				allowAbort={false}
				busyRequestIds={busyRequestIds}
				onDecide={(request): void => {
					sessionApprovals.clearNotice();
					void decide(request);
				}}
				{...slots}
				{...(props.isPhone ? { forcedTier: 'phone' } : {})}
				viewMode={props.viewMode ?? 'all'}
				pendingLogins={props.pendingLogins}
				historyUnavailable={central.kind === 'loaded' && central.historyFailed}
				loading={central.kind === 'loading' || sessionApprovals.listing.kind === 'loading'}
				unavailable={central.kind === 'not-permitted' || central.kind === 'unavailable'}
				nowMs={deadlineTick}
				deadlineMsByRequestId={deadlines}
				paneSplit={split}
				onPaneSplitChange={(next) => {
					setSplit(next);
					store?.save(next);
				}}
				phoneControls={
					<>
						{props.phoneViewSwitch}
						{props.refreshSlot === undefined ? null : refresh}
					</>
				}
				{...(agentFilter ? { agentFilterLabel: agentFilter } : {})}
				onResetAgentFilter={() => setAgentFilter(undefined)}
				renderLocation={({ selected, visible, status, reveal, filter }) => (
					<AgentPageLocation
						page="approvals"
						selection={selected && selected.kind !== 'machineLogin' ? agentItem(selected) : null}
						visibleItems={visible
							.filter((item) => item.status === 'waiting' && item.kind !== 'machineLogin')
							.map(agentItem)}
						listFilter={{
							filterId: 'approvals',
							label: agentFilter ?? (status === 'terminal' ? 'decided' : status),
						}}
						availableCardKinds={
							props.canCreateWorkspace
								? ['approvalDecision', 'createWorkspace']
								: ['approvalDecision']
						}
						onViewAction={(action) => {
							if ('itemId' in action && action.itemKind === 'approval') {
								const id = parseApprovalRequestId(action.itemId);
								if (id && !reveal(id)) location.assign(approvalsDeeplinkPath(id));
							}
							if (action.kind === 'set-filter' && action.filterId === 'approvals') {
								const value = action.value.toLowerCase();
								if (
									value === 'waiting' ||
									value === 'all' ||
									value === 'decided' ||
									value === 'machine-login'
								) {
									setAgentFilter(value);
									if (value === 'machine-login') filter('waiting', 'Machine login');
									else filter(value === 'decided' ? 'terminal' : value);
								}
							}
						}}
					/>
				)}
				queueFooter={
					sessionApprovals.hasMore ? (
						<LoadMoreSessionApprovals
							loading={sessionApprovals.loadingMore}
							onLoad={() => {
								void sessionApprovals.loadMore();
							}}
						/>
					) : null
				}
				topBanner={
					<>
						{/* At once, never waiting for the inbox: a durable approval reads over its own port. */}
						{focusedApprovalId !== undefined ? (
							<FocusedApprovalPanel
								focusedApprovalId={focusedApprovalId}
								sessionActionFocus={
									focusedSession
										? 'visible'
										: sessionApprovals.listing.kind === 'loading' ||
											  sessionApprovals.searchingFocused
											? 'loading'
											: 'absent'
								}
								organizationId={organizationId}
								readLiveApproval={readFocusedLiveApproval}
								refreshToken={focusRefreshToken}
								liveApprovalGone={
									focusedRead !== null &&
									focusedRead.requestId === focusedApprovalId &&
									focusedRead.view === null
								}
								nextOperationId={personLink.nextId}
								{...(props.sessionJoinApprovalPort === undefined
									? {}
									: { sessionJoinApprovalPort: props.sessionJoinApprovalPort })}
							/>
						) : null}
						<ApprovalsWorkbenchStatus
							message={shownWords}
							loading={central.kind === 'loading'}
							historyWarning={
								central.kind === 'loaded' && central.historyFailed ? historyUnavailableWords : null
							}
							moreWaiting={
								central.kind === 'loaded' && central.hasMoreWaiting ? moreWaitingWords : null
							}
						/>
						{confirmation === null || factors === undefined ? null : (
							<StepUpConfirmation
								key={`${confirmation.approvalId}:${confirmation.decision}`}
								presentation="dialog"
								verify={factors.verifySecondFactor}
								{...(factors.confirmPasskey === undefined
									? {}
									: { confirmPasskey: factors.confirmPasskey })}
								heading="Confirm your session decision"
								{...(confirmationWords === undefined ? {} : { description: confirmationWords })}
								initialMethod={confirmation.initialMethod}
								initialError={confirmation.initialError}
								finish={confirmation.finish}
							/>
						)}
					</>
				}
			/>
		</div>
	);
}
