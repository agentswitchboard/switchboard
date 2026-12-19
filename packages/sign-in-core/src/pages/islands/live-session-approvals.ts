import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import type { StepUpMethodView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { useState, useRef, useCallback, useMemo, type RefObject } from 'react';

import type {
	OrganizationAdminLink,
	OrganizationAdminPorts,
	PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { formatApprovalDeadline } from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	decideSessionApproval,
	listMyMachineSessionApprovals,
	readSessionApproval,
	type SessionApprovalRead,
	type SessionApprovalDecisionOutcome,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type {
	PersonSessionApprovalRefusal,
	SessionActionApprovalRecord,
} from '#sign-in-core/person-link/session-approvals-wire';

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

const unavailableRead = { kind: 'unavailable' } satisfies SessionApprovalsListing;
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

function refreshedListing(
	current: SessionApprovalsState,
	loaded: SessionApprovalsListing,
): SessionApprovalsListing {
	if (loaded.kind !== 'loaded' || current.kind !== 'loaded') return loaded;
	const previous = new Map(current.approvals.map((record) => [record.approvalId, record]));
	return {
		...loaded,
		approvals: loaded.approvals.map((record) => {
			const existing = previous.get(record.approvalId);
			return existing === undefined ? record : preferLaterApproval(existing, record);
		}),
	};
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
	readonly reload: (link: OrganizationAdminLink) => Promise<readonly SessionActionApprovalRecord[]>;
	readonly close: (link: OrganizationAdminLink) => void;
	readonly decide: (approvalId: string, decision: SessionActionApprovalDecision) => Promise<void>;
	readonly clearNotice: () => void;
}

/** Loads and settles Central's durable session approvals on the page's existing person link. */
export function useLiveSessionApprovals(props: {
	readonly scope: SessionApprovalScope;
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
	const [{ listing, focusedRead }, setSnapshot] = useState<SessionApprovalSnapshot>({
		listing: { kind: 'loading' },
		focusedRead: { kind: 'idle' },
	});
	const [focusedFor, setFocusedFor] = useState(focusedApprovalId);
	const focusGeneration = useRef(0);
	const [loadPhase, setLoadPhase] = useState<'idle' | 'refresh' | 'more'>('idle');
	const [pageNotice, setPageNotice] = useState<string | null>(null);
	const loading = useRef(false);
	const [pendingDecision, setPendingDecision] = useState<PendingSessionDecision | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [confirmation, setConfirmation] = useState<SessionDecisionConfirmation | null>(null);
	const [busy, setBusy] = useState(false);
	const [loadedFor, setLoadedFor] = useState(scope);
	const loadGeneration = useRef(0);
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
		setSnapshot({ listing: { kind: 'loading' }, focusedRead: { kind: 'idle' } });
		setFocusedFor(focusedApprovalId);
		setLoadPhase('idle');
		setPageNotice(null);
		setNotice(null);
		setBusy(false);
		setPendingDecision(null);
		setConfirmation(null);
	} else if (focusedFor !== focusedApprovalId) {
		setFocusedFor(focusedApprovalId);
		setSnapshot((current) => ({ ...current, focusedRead: { kind: 'idle' } }));
	}

	// A new focus or scope detaches the old inbox ref before starting its replacement load.
	const close = useCallback((link: OrganizationAdminLink): void => {
		focusGeneration.current += 1;
		if (decisionLink.current === link) decisionLink.current = null;
		pendingConfirmation.current?.(false);
		pendingConfirmation.current = null;
		retainedDecisions.current.clear();
		setPendingDecision(null);
	}, []);

	async function loadMore(): Promise<void> {
		const link = linkRef.current;
		if (link === null || loading.current || listing.kind !== 'loaded' || !listing.hasMore) return;
		const generation = loadGeneration.current;
		loading.current = true;
		setLoadPhase('more');
		setPageNotice(null);
		const page = await listMyMachineSessionApprovals(link, undefined, {
			after: listing.nextCursor,
		}).catch(() => unavailableRead);
		if (linkRef.current !== link || generation !== loadGeneration.current) return;
		if (page.kind === 'loaded')
			setSnapshot((current) => ({ ...current, listing: mergeSessionPage(current.listing, page) }));
		else setPageNotice('More session approvals could not be loaded. Try again.');
		loading.current = false;
		setLoadPhase('idle');
	}

	const readFocus = useCallback(
		async (link: OrganizationAdminLink, approvalId: string, generation: number): Promise<void> => {
			const reply = await readSessionApproval(link, { approvalId }).catch(() => unavailableRead);
			if (linkRef.current !== link || generation !== focusGeneration.current) return;
			setSnapshot((current) => ({
				...current,
				focusedRead: settleFocusedRead(current, approvalId, reply),
			}));
		},
		[linkRef],
	);

	function retryFocused(): void {
		const link = linkRef.current;
		if (link === null || focusedApprovalId === undefined) return;
		const generation = ++focusGeneration.current;
		setSnapshot((current) => ({
			...current,
			focusedRead: { kind: 'loading', approvalId: focusedApprovalId },
		}));
		void readFocus(link, focusedApprovalId, generation);
	}

	const reload = useCallback(
		async (link: OrganizationAdminLink): Promise<readonly SessionActionApprovalRecord[]> => {
			const generation = ++loadGeneration.current;
			const focusGen = ++focusGeneration.current;
			loading.current = true;
			setLoadPhase('refresh');
			setPageNotice(null);
			setSnapshot((current) => {
				if (focusedApprovalId === undefined) return { ...current, focusedRead: { kind: 'idle' } };
				if (
					current.focusedRead.kind === 'approval' &&
					current.focusedRead.approval.approvalId === focusedApprovalId
				)
					return current;
				return { ...current, focusedRead: { kind: 'loading', approvalId: focusedApprovalId } };
			});
			// Enqueue the direct read first on the ordered link. Each result publishes independently.
			const focus =
				focusedApprovalId === undefined ? undefined : readFocus(link, focusedApprovalId, focusGen);
			const list = listMyMachineSessionApprovals(link)
				.catch(() => unavailableRead)
				.then((loaded): readonly SessionActionApprovalRecord[] => {
					if (linkRef.current !== link || generation !== loadGeneration.current) return [];
					setSnapshot((current) => ({
						...current,
						listing: refreshedListing(current.listing, loaded),
					}));
					loading.current = false;
					setLoadPhase('idle');
					return loaded.kind === 'loaded' ? loaded.approvals : [];
				});
			const [, approvals] = await Promise.all([focus, list]);
			return approvals;
		},
		[linkRef, focusedApprovalId, readFocus],
	);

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
				status: approval.state === 'pending' ? 'waiting' : approval.state,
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
				setSnapshot((current) => ({
					listing:
						current.listing.kind === 'loaded'
							? {
									...current.listing,
									approvals: current.listing.approvals.map((record) =>
										record.approvalId === approvalId
											? preferLaterApproval(record, outcome.approval)
											: record,
									),
								}
							: current.listing,
					focusedRead:
						current.focusedRead.kind === 'approval' &&
						current.focusedRead.approval.approvalId === approvalId
							? {
									kind: 'approval',
									approval: preferLaterApproval(current.focusedRead.approval, outcome.approval),
								}
							: current.focusedRead,
				}));
				break;
			case 'refused':
				if (outcome.reason === 'secondFactorRequired') props.onApprovalStepUpLapsed?.();
				setNotice(refusalWords[outcome.reason]);
				if (outcome.reason !== 'secondFactorRequired' && outcome.reason !== 'operationConflict') {
					await reload(link);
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
		loadingMore: loadPhase !== 'idle',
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
