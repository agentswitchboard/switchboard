import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import type { StepUpMethodView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState, useRef, useCallback, useMemo, type RefObject } from 'react';

import type {
	OrganizationAdminLink,
	OrganizationAdminPorts,
	PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { formatApprovalDeadline } from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	decideSessionApproval,
	readSessionApproval,
	type SessionApprovalRead,
	type SessionApprovalDecisionOutcome,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type {
	PersonSessionApprovalRefusal,
	SessionActionApprovalRecord,
} from '#sign-in-core/person-link/session-approvals-wire';

import { isSessionApprovalExpired, sessionApprovalsListQuery } from './approval-list-queries';
import { centralQueryKey, PersonLinkQueryFailure } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
import { passkeyNotCompletedWords } from './step-up-notices';

export type SessionApprovalFactors = Pick<
	OrganizationAdminPorts,
	'verifySecondFactor' | 'confirmPasskey'
>;

type SessionApprovalsState = { readonly kind: 'loading' } | SessionApprovalsListing;

export function sessionApprovalsUnavailable(listing: SessionApprovalsState): boolean {
	return (
		listing.kind === 'unavailable' ||
		(listing.kind === 'refused' &&
			listing.reason !== 'notPermitted' &&
			listing.reason !== 'notMember')
	);
}

const unavailableDecision = { kind: 'unavailable' } satisfies SessionApprovalDecisionOutcome;

const refusalWords: Readonly<Record<PersonSessionApprovalRefusal['kind'], string>> = {
	notPermitted: 'You do not have permission to decide this session approval.',
	secondFactorRequired: 'Switchboard still requires a recent second factor. Try again.',
	notMachineOwner: 'This session approval is no longer available to you.',
	notMember: 'This session approval is no longer available to you.',
	workspaceArchived: 'This workspace was archived. The session approval can no longer be decided.',
	approvalNotFound: 'This session approval is no longer available to you.',
	approvalAlreadyTerminal: 'This session approval has already ended.',
	invalidCursor: 'Switchboard could not find that session approval. Refresh to try again.',
	operationConflict: 'That decision conflicts with an earlier one. Choose again.',
};

function preferLaterApproval(
	current: SessionActionApprovalRecord,
	received: SessionActionApprovalRecord,
): SessionActionApprovalRecord {
	if (current.state !== 'pending' && received.state === 'pending') return current;
	if (current.state === 'pending' && received.state !== 'pending') return received;
	return Date.parse(current.updatedAt) > Date.parse(received.updatedAt) ||
		(current.consumedAt !== null && received.consumedAt === null)
		? current
		: received;
}

interface SessionApprovalScope {
	readonly organizationId: string;
	readonly personLink: PersonLinkCallPorts;
}

type LoadedSessions = Extract<SessionApprovalsListing, { kind: 'loaded' }>;

function mergeSessionPage(
	current: SessionApprovalsState,
	page: LoadedSessions,
): SessionApprovalsState {
	if (current.kind !== 'loaded') return current;
	const approvals = new Map(current.approvals.map((record) => [record.approvalId, record]));
	for (const record of page.approvals) {
		const existing = approvals.get(record.approvalId);
		approvals.set(
			record.approvalId,
			existing === undefined ? record : preferLaterApproval(existing, record),
		);
	}
	return { ...page, approvals: [...approvals.values()] };
}

/**
 * A session decision waiting on the person's second factor through the step-up dialog: which one,
 * where the dialog opens, and how it settles.
 */
export interface SessionDecisionConfirmation {
	readonly approvalId: string;
	readonly decision: SessionActionApprovalDecision;
	/** The dialog opens on the app code: a passkey was already tried, or none is offered. */
	readonly initialMethod: StepUpMethodView;
	/** Why the dialog opened, when a passkey did not complete. */
	readonly initialError: string | null;
	readonly finish: (confirmed: boolean) => void;
}

/** The session decision in flight, so its own button shows it confirming. */
export interface PendingSessionDecision {
	readonly requestId: string;
	readonly decision: SessionActionApprovalDecision;
}

type FocusedSessionApprovalState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'loading'; readonly approvalId: string }
	| { readonly kind: 'approval'; readonly approval: SessionActionApprovalRecord }
	| { readonly kind: 'not-found'; readonly approvalId: string }
	| { readonly kind: 'unavailable'; readonly approvalId: string };

export type SessionActionFocusState = 'loading' | 'visible' | 'absent' | 'unavailable';

interface SessionApprovalSnapshot {
	readonly listing: SessionApprovalsState;
	readonly focusedRead: FocusedSessionApprovalState;
}

function settleFocusedRead(
	current: SessionApprovalSnapshot,
	approvalId: string,
	reply: SessionApprovalRead,
): FocusedSessionApprovalState {
	const { listing, focusedRead } = current;
	const prior =
		focusedRead.kind === 'approval' && focusedRead.approval.approvalId === approvalId
			? focusedRead
			: undefined;
	switch (reply.kind) {
		case 'refused':
		case 'not-found':
			return { kind: 'not-found', approvalId };
		case 'unavailable':
			return prior ?? { kind: 'unavailable', approvalId };
		case 'approval': {
			const listed =
				listing.kind === 'loaded'
					? listing.approvals.find((row) => row.approvalId === approvalId)
					: undefined;
			const approval = prior ? preferLaterApproval(prior.approval, reply.approval) : reply.approval;
			return {
				kind: 'approval',
				approval: listed ? preferLaterApproval(listed, approval) : approval,
			};
		}
		default:
			return reply satisfies never;
	}
}

function mergeFocusedApproval(
	listing: SessionApprovalsState,
	focusedRead: FocusedSessionApprovalState,
	approvalId: string | undefined,
): readonly SessionActionApprovalRecord[] {
	const rows = listing.kind === 'loaded' ? listing.approvals : [];
	if (focusedRead.kind === 'not-found' && focusedRead.approvalId === approvalId)
		return rows.filter((row) => row.approvalId !== approvalId);
	if (focusedRead.kind !== 'approval' || focusedRead.approval.approvalId !== approvalId)
		return rows;
	const focused = focusedRead.approval;
	if (!rows.some((row) => row.approvalId === approvalId)) return [focused, ...rows];
	return rows.map((row) =>
		row.approvalId === approvalId ? preferLaterApproval(row, focused) : row,
	);
}

const subjectWords: Readonly<Record<SessionActionApprovalCardRecord['subject']['kind'], string>> = {
	sessionAdmission: 'session admission',
	sessionFullAccess: 'full access',
};

/** What the step-up says it confirms: the decision, its action and its workspace. */
export function sessionDecisionConfirmationWords(
	record: SessionActionApprovalCardRecord | undefined,
	decision: SessionActionApprovalDecision,
): string | undefined {
	if (record === undefined) return undefined;
	const verb = decision === 'approve' ? 'approving' : 'declining';
	return `Confirm ${verb} ${subjectWords[record.subject.kind]} in ${record.workspace}.`;
}

interface SessionApprovalsController {
	readonly hasMore: boolean;
	readonly loadingMore: boolean;
	readonly focusedStatus: SessionActionFocusState;
	readonly retryFocused: () => void;
	readonly approvals: readonly SessionActionApprovalRecord[];
	readonly loadMore: () => Promise<void>;
	readonly records: readonly SessionActionApprovalCardRecord[];
	readonly listing: SessionApprovalsState;
	readonly busyRequestIds: ReadonlySet<string>;
	readonly pendingDecision: PendingSessionDecision | null;
	readonly notice: string | null;
	readonly confirmation: SessionDecisionConfirmation | null;
	readonly reload: () => void;
	readonly refreshing: boolean;
	readonly close: (link: OrganizationAdminLink) => void;
	readonly decide: (approvalId: string, decision: SessionActionApprovalDecision) => Promise<void>;
	readonly clearNotice: () => void;
}

/** Loads and settles Central's durable session approvals on the page's existing person link. */
export function useLiveSessionApprovals(props: {
	readonly scope: SessionApprovalScope;
	readonly store: PersonLinkStore;
	readonly linkRef: RefObject<OrganizationAdminLink | null>;
	readonly deadlineTick: number;
	readonly machineLabels?: ReadonlyMap<string, string>;
	readonly focusedApprovalId?: string;
	readonly factorsAvailable: boolean;
	/**
	 * Sign-in's passkey confirmation. When Central asks for a second factor, it runs at once, with
	 * no dialog; only when it does not complete does the step-up dialog open, on the app code.
	 */
	readonly confirmPasskey?: () => Promise<boolean>;
	readonly onApprovalStepUpLapsed?: () => void;
	readonly onApprovalStepUpRenewed?: () => void;
}): SessionApprovalsController {
	const { scope, linkRef, focusedApprovalId, deadlineTick } = props;
	const { store } = props;
	const { organizationId, sessionGeneration } = store.getSnapshot();
	const sessionKey = (params: object): ReturnType<typeof centralQueryKey> =>
		centralQueryKey(sessionGeneration, organizationId, 'personSessionApproval', params);
	const focusKey = sessionKey({
		operation: 'readSessionApproval',
		approvalId: focusedApprovalId,
		shape: 'focus',
	});
	const listOptions = sessionApprovalsListQuery(store);
	const listKey = listOptions.queryKey;
	// Register the direct read before the paginated listing on the ordered link.
	const focus = useQuery(
		{
			queryKey: focusKey,
			enabled: focusedApprovalId !== undefined,
			staleTime: 15_000,
			queryFn: async () => {
				if (focusedApprovalId === undefined) throw new Error('Missing session approval');
				const result = await readSessionApproval(store.checked, { approvalId: focusedApprovalId });
				if (result.kind === 'unavailable') throw new PersonLinkQueryFailure(result);
				const prior = store.queryClient.getQueryData<SessionApprovalRead>(focusKey);
				if (result.kind === 'approval' && prior?.kind === 'approval')
					return { ...result, approval: preferLaterApproval(prior.approval, result.approval) };
				return result;
			},
		},
		store.queryClient,
	);
	const sessions = useInfiniteQuery(listOptions, store.queryClient);
	const [explicitRefreshFailed, setExplicitRefreshFailed] = useState(false);
	if (sessions.isSuccess && explicitRefreshFailed) setExplicitRefreshFailed(false);
	const listing = useMemo((): SessionApprovalsState => {
		// A failed continuation leaves the earlier pages valid and offers Load more again.
		if (
			sessions.isError &&
			(!sessions.data || (explicitRefreshFailed && !sessions.isFetchNextPageError))
		) {
			const failure = sessions.error;
			if (
				failure instanceof PersonLinkQueryFailure &&
				(failure.detail.kind === 'link-refused' || failure.detail.kind === 'call-refused') &&
				failure.detail.reason.kind === 'notPermitted'
			)
				return { kind: 'refused', reason: 'notPermitted' };
			if (
				failure instanceof PersonLinkQueryFailure &&
				failure.detail.kind === 'call-refused' &&
				failure.detail.reason.kind === 'notMember'
			)
				return { kind: 'refused', reason: 'notMember' };
			return { kind: 'unavailable' };
		}
		const pages = sessions.data?.pages;
		const first = pages?.[0];
		if (!first || !pages) return { kind: 'loading' };
		return pages.slice(1).reduce<SessionApprovalsState>(mergeSessionPage, first);
	}, [
		explicitRefreshFailed,
		sessions.isError,
		sessions.isFetchNextPageError,
		sessions.error,
		sessions.data,
	]);
	const focusedRead = useMemo((): FocusedSessionApprovalState => {
		if (!focusedApprovalId) return { kind: 'idle' };
		if (focus.data)
			return settleFocusedRead(
				{ listing, focusedRead: { kind: 'idle' } },
				focusedApprovalId,
				focus.data,
			);
		if (!focus.error) return { kind: 'loading', approvalId: focusedApprovalId };
		const failure = focus.error;
		return {
			kind:
				failure instanceof PersonLinkQueryFailure &&
				(failure.detail.kind === 'call-refused' ||
					(failure.detail.kind === 'link-refused' && failure.detail.reason.kind === 'notPermitted'))
					? 'not-found'
					: 'unavailable',
			approvalId: focusedApprovalId,
		};
	}, [focusedApprovalId, listing, focus.data, focus.error]);
	const [pageNotice, setPageNotice] = useState<string | null>(null);
	const [pendingDecision, setPendingDecision] = useState<PendingSessionDecision | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [confirmation, setConfirmation] = useState<SessionDecisionConfirmation | null>(null);
	const [busy, setBusy] = useState(false);
	const [loadedFor, setLoadedFor] = useState(scope);

	const decisionLink = useRef<OrganizationAdminLink | null>(null);
	const pendingConfirmation = useRef<((confirmed: boolean) => void) | null>(null);
	const retainedDecisions = useRef(
		new Map<
			string,
			{
				readonly decision: SessionActionApprovalDecision;
				readonly operationId: string;
			}
		>(),
	);

	if (loadedFor !== scope) {
		setLoadedFor(scope);
		setExplicitRefreshFailed(false);

		setPageNotice(null);
		setNotice(null);
		setBusy(false);
		setPendingDecision(null);
		setConfirmation(null);
	}
	// A new focus or scope detaches the old inbox ref before starting its replacement load.
	const close = useCallback((link: OrganizationAdminLink): void => {
		if (decisionLink.current === link) decisionLink.current = null;
		pendingConfirmation.current?.(false);
		pendingConfirmation.current = null;
		retainedDecisions.current.clear();
		setPendingDecision(null);
	}, []);

	async function loadMore(): Promise<void> {
		if (!sessions.hasNextPage || sessions.isFetching) return;
		setPageNotice(null);
		const result = await sessions.fetchNextPage({ cancelRefetch: false });
		if (result.isFetchNextPageError)
			setPageNotice('More session approvals could not be loaded. Try again.');
	}
	function retryFocused(): void {
		if (focusedApprovalId !== undefined) void focus.refetch();
	}
	function reload(explicit = true): void {
		const link = linkRef.current;
		if (explicit) setExplicitRefreshFailed(false);
		if (focus.isFetching)
			void store.queryClient.cancelQueries({ queryKey: focusKey }, { silent: true });
		retryFocused();
		setPageNotice(null);
		store.queryClient.setQueryData<typeof sessions.data>(
			listKey,
			(previous) =>
				previous && {
					pages: previous.pages.slice(0, 1),
					pageParams: previous.pageParams.slice(0, 1),
				},
		);
		void sessions.refetch({ cancelRefetch: true }).then((result) => {
			if (explicit && store.isActive() && linkRef.current === link && result.isError)
				setExplicitRefreshFailed(true);
		});
	}
	const mergedApprovals = useMemo(
		() => mergeFocusedApproval(listing, focusedRead, focusedApprovalId),
		[listing, focusedRead, focusedApprovalId],
	);
	const focusedStatus: SessionActionFocusState =
		focusedApprovalId === undefined
			? 'absent'
			: mergedApprovals.some((row) => row.approvalId === focusedApprovalId)
				? 'visible'
				: focusedRead.kind === 'loading' || focusedRead.kind === 'idle'
					? 'loading'
					: focusedRead.kind === 'unavailable'
						? 'unavailable'
						: 'absent';

	const records = useMemo(
		(): readonly SessionActionApprovalCardRecord[] =>
			mergedApprovals.map((approval) => ({
				kind: 'sessionAction',
				requestId: approval.approvalId,
				workspaceId: approval.workspaceId,
				workspace: approval.workspaceName,
				machineId: approval.machineId,
				machineLabel:
					props.machineLabels?.get(approval.machineId) ??
					props.machineLabels?.get(approval.enrollmentId) ??
					approval.machineId,
				status:
					approval.state === 'pending'
						? isSessionApprovalExpired(approval.expiresAt, deadlineTick)
							? 'expired'
							: 'waiting'
						: approval.state,
				subject: approval.subject,
				expiresLabel: formatApprovalDeadline(approval.expiresAt, deadlineTick),
				decidedAt: approval.decidedAt,
				consumedAt: approval.consumedAt,
			})),
		[mergedApprovals, deadlineTick, props.machineLabels],
	);

	const busyRequestIds = useMemo(
		() => new Set(busy ? records.map((record) => record.requestId) : []),
		[busy, records],
	);

	async function decide(
		approvalId: string,
		decision: SessionActionApprovalDecision,
	): Promise<void> {
		const link = linkRef.current;
		if (
			link === null ||
			decisionLink.current !== null ||
			!records.some((record) => record.requestId === approvalId && record.status === 'waiting')
		)
			return;

		const retained = retainedDecisions.current.get(approvalId);
		const operationId =
			retained?.decision === decision ? retained.operationId : scope.personLink.nextId();
		retainedDecisions.current.set(approvalId, { decision, operationId });
		decisionLink.current = link;
		setBusy(true);
		setPendingDecision({ requestId: approvalId, decision });
		clearNotice();
		const outcome = await decideSessionApproval(
			link,
			{ approvalId, operationId, decision },
			async (): Promise<boolean> => {
				props.onApprovalStepUpLapsed?.();
				if (linkRef.current !== link || !props.factorsAvailable) return false;
				const { confirmPasskey } = props;
				let initialError: string | null = null;
				if (confirmPasskey !== undefined) {
					// The passkey first, with no dialog; it opens only when the passkey does not complete.
					const passkeyConfirmed = await confirmPasskey().catch(() => false);
					if (linkRef.current !== link) return false;
					if (passkeyConfirmed) {
						props.onApprovalStepUpRenewed?.();
						return true;
					}
					initialError = passkeyNotCompletedWords;
				}
				return new Promise<boolean>((resolve) => {
					pendingConfirmation.current = resolve;
					setConfirmation({
						approvalId,
						decision,
						initialMethod: 'app',
						initialError,
						finish: (confirmed: boolean): void => {
							if (pendingConfirmation.current !== resolve) return;
							pendingConfirmation.current = null;
							setConfirmation(null);
							if (confirmed) props.onApprovalStepUpRenewed?.();
							resolve(confirmed);
						},
					});
				});
			},
		).catch(() => unavailableDecision);
		if (linkRef.current !== link) return;
		if (outcome.kind !== 'unavailable') retainedDecisions.current.delete(approvalId);
		switch (outcome.kind) {
			case 'decided':
				store.queryClient.setQueryData<typeof sessions.data>(
					listKey,
					(previous) =>
						previous && {
							...previous,
							pages: previous.pages.map((page) => ({
								...page,
								approvals: page.approvals.map((record) =>
									record.approvalId === approvalId
										? preferLaterApproval(record, outcome.approval)
										: record,
								),
							})),
						},
				);
				if (approvalId === focusedApprovalId)
					store.queryClient.setQueryData(focusKey, {
						kind: 'approval',
						approval: outcome.approval,
					});
				break;
			case 'refused':
				if (outcome.reason === 'secondFactorRequired') props.onApprovalStepUpLapsed?.();
				setNotice(refusalWords[outcome.reason]);
				if (outcome.reason !== 'secondFactorRequired' && outcome.reason !== 'operationConflict') {
					reload(false);
				}
				break;
			case 'unavailable':
				setNotice('Switchboard did not answer. Your session decision is safe to send again.');
				break;
			case 'not-confirmed':
				props.onApprovalStepUpLapsed?.();
				if (!props.factorsAvailable)
					setNotice('Confirm with your second factor to finish this decision.');
				break;
			default:
				outcome satisfies never;
		}
		if (linkRef.current === link) {
			decisionLink.current = null;
			setBusy(false);
			setPendingDecision(null);
		}
	}

	const clearNotice = (): void => {
		setNotice(null);
		setPageNotice(null);
	};
	return {
		records,
		listing,
		hasMore: listing.kind === 'loaded' && listing.hasMore,
		loadingMore: sessions.isFetching,
		refreshing: sessions.isFetching && !sessions.isFetchingNextPage,
		focusedStatus,
		retryFocused,
		approvals: mergedApprovals,
		loadMore,
		busyRequestIds,
		pendingDecision,
		notice: pageNotice ?? notice,
		confirmation,
		reload,
		close,
		decide,
		clearNotice,
	};
}
