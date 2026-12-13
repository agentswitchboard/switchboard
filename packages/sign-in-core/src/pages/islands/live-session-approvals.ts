import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import type { StepUpMethodView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';

import { listEveryOrganizationWorkspace } from '#sign-in-core/pages/islands/device-approval-workspaces';
import type {
	OrganizationAdminLink,
	OrganizationAdminPorts,
	PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { passkeyNotCompletedWords } from '#sign-in-core/pages/islands/organization-admin-step-up';
import { formatApprovalDeadline } from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	decideSessionApproval,
	listMyMachineSessionApprovals,
	maxFocusedPages,
	type SessionApprovalDecisionOutcome,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type {
	PersonSessionApprovalRefusal,
	SessionActionApprovalRecord,
	SessionApprovalCursor,
} from '#sign-in-core/person-link/session-approvals-wire';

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

const unavailableListing = { kind: 'unavailable' } satisfies SessionApprovalsListing;
const unavailableDecision = { kind: 'unavailable' } satisfies SessionApprovalDecisionOutcome;

const refusalWords: Readonly<Record<PersonSessionApprovalRefusal['kind'], string>> = {
	notPermitted: 'You do not have permission to decide this session approval.',
	secondFactorRequired: 'Central still requires a recent second factor. Try again.',
	notMachineOwner: 'This session approval is no longer available to you.',
	notMember: 'This session approval is no longer available to you.',
	workspaceArchived: 'This workspace was archived. The session approval can no longer be decided.',
	approvalNotFound: 'This session approval is no longer available to you.',
	approvalAlreadyTerminal: 'This session approval has already ended.',
	invalidCursor: 'Central could not find that session approval. Refresh to try again.',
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

const noWorkspaceNames: ReadonlyMap<string, string> = new Map();

/**
 * Workspace ID to name for the caller's workspaces, best-effort: a listing that fails, is refused
 * or is not served gives no names, and each card falls back to its workspace ID.
 */
async function readWorkspaceNames(
	link: OrganizationAdminLink,
	nextId: () => string,
): Promise<ReadonlyMap<string, string>> {
	const listed = await listEveryOrganizationWorkspace({ link, nextId }).catch(() => null);
	if (listed === null) return noWorkspaceNames;
	return new Map(listed.map((workspace) => [workspace.workspaceId, workspace.name]));
}

const subjectWords: Readonly<Record<SessionActionApprovalCardRecord['subject']['kind'], string>> = {
	sessionAdmission: 'session admission',
	sessionFullAccess: 'full access',
};

/** What the step-up says it confirms: the decision, its action and, when named, its workspace. */
export function sessionDecisionConfirmationWords(
	record: SessionActionApprovalCardRecord | undefined,
	decision: SessionActionApprovalDecision,
): string | undefined {
	if (record === undefined) return undefined;
	const verb = decision === 'approve' ? 'approving' : 'declining';
	const where = record.workspace === record.workspaceId ? '' : ` in ${record.workspace}`;
	return `Confirm ${verb} ${subjectWords[record.subject.kind]}${where}.`;
}

interface SessionApprovalsController {
	readonly hasMore: boolean;
	readonly loadingMore: boolean;
	readonly searchingFocused: boolean;
	readonly loadMore: () => Promise<void>;
	readonly records: readonly SessionActionApprovalCardRecord[];
	readonly listing: SessionApprovalsState;
	readonly busyRequestIds: ReadonlySet<string>;
	readonly pendingDecision: PendingSessionDecision | null;
	readonly notice: string | null;
	readonly confirmation: SessionDecisionConfirmation | null;
	readonly reload: (link: OrganizationAdminLink) => Promise<void>;
	readonly close: (link: OrganizationAdminLink) => void;
	readonly decide: (approvalId: string, decision: SessionActionApprovalDecision) => Promise<void>;
	readonly clearNotice: () => void;
}

/** Loads and settles Central's durable session approvals on the page's existing person link. */
export function useLiveSessionApprovals(props: {
	readonly scope: SessionApprovalScope;
	readonly linkRef: React.RefObject<OrganizationAdminLink | null>;
	readonly deadlineTick: number;
	readonly focusedApprovalId?: string;
	readonly factorsAvailable: boolean;
	/**
	 * Sign-in's passkey confirmation. When Central asks for a second factor, it runs at once, with
	 * no dialog; only when it does not complete does the step-up dialog open, on the app code.
	 */
	readonly confirmPasskey?: () => Promise<boolean>;
}): SessionApprovalsController {
	const { scope, linkRef, focusedApprovalId, deadlineTick } = props;
	const [listing, setListing] = React.useState<SessionApprovalsState>({ kind: 'loading' });
	const [loadPhase, setLoadPhase] = React.useState<'idle' | 'refresh' | 'search' | 'more'>('idle');
	const [pageNotice, setPageNotice] = React.useState<string | null>(null);
	const loading = React.useRef(false);
	const [pendingDecision, setPendingDecision] = React.useState<PendingSessionDecision | null>(null);
	const [notice, setNotice] = React.useState<string | null>(null);
	const [confirmation, setConfirmation] = React.useState<SessionDecisionConfirmation | null>(null);
	const [workspaceNames, setWorkspaceNames] =
		React.useState<ReadonlyMap<string, string>>(noWorkspaceNames);
	const [busy, setBusy] = React.useState(false);
	const [loadedFor, setLoadedFor] = React.useState(scope);
	const loadGeneration = React.useRef(0);
	const decisionLink = React.useRef<OrganizationAdminLink | null>(null);
	const pendingConfirmation = React.useRef<((confirmed: boolean) => void) | null>(null);
	const retainedDecisions = React.useRef(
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
		setListing({ kind: 'loading' });
		setLoadPhase('idle');
		setPageNotice(null);
		setNotice(null);
		setBusy(false);
		setPendingDecision(null);
		setConfirmation(null);
		setWorkspaceNames(noWorkspaceNames);
	}

	const close = React.useCallback((link: OrganizationAdminLink): void => {
		if (decisionLink.current === link) decisionLink.current = null;
		pendingConfirmation.current?.(false);
		pendingConfirmation.current = null;
		retainedDecisions.current.clear();
		setPendingDecision(null);
	}, []);

	const { nextId } = scope.personLink;
	// Names arrive independently of the cards and are valid for the entire listing generation.
	const loadWorkspaceNames = React.useCallback(
		(link: OrganizationAdminLink, generation: number): void => {
			void readWorkspaceNames(link, nextId).then((names): void => {
				if (linkRef.current === link && generation === loadGeneration.current)
					setWorkspaceNames(names);
			});
		},
		[linkRef, nextId],
	);

	const continueListing = React.useCallback(
		async (input: {
			readonly link: OrganizationAdminLink;
			readonly generation: number;
			readonly cursor: SessionApprovalCursor;
			readonly target?: string;
			readonly needNames: boolean;
		}): Promise<void> => {
			const { link, generation, target } = input;
			let needNames = input.needNames;
			// Publish each focused page before asking for the next, so even a failed search
			// leaves a usable cursor. A manual load asks for one normal batch instead.
			async function appendAfter(after: SessionApprovalCursor, remaining: number): Promise<void> {
				const loaded = await listMyMachineSessionApprovals(
					link,
					undefined,
					target === undefined ? { after } : { after, maxPages: 1 },
				).catch(() => unavailableListing);
				if (linkRef.current !== link || generation !== loadGeneration.current) return;
				if (loaded.kind !== 'loaded') {
					setPageNotice('More session approvals could not be loaded. Try again.');
					return;
				}
				setListing((current) => mergeSessionPage(current, loaded));
				if (needNames && loaded.approvals.length > 0) {
					needNames = false;
					loadWorkspaceNames(link, generation);
				}
				if (
					target !== undefined &&
					remaining > 1 &&
					loaded.hasMore &&
					!loaded.approvals.some((record) => record.approvalId === target)
				) {
					await appendAfter(loaded.nextCursor, remaining - 1);
				}
			}
			await appendAfter(input.cursor, maxFocusedPages);
			if (linkRef.current !== link || generation !== loadGeneration.current) return;
			loading.current = false;
			setLoadPhase('idle');
		},
		[linkRef, loadWorkspaceNames],
	);

	async function loadMore(): Promise<void> {
		const link = linkRef.current;
		if (link === null || loading.current || listing.kind !== 'loaded' || !listing.hasMore) return;
		loading.current = true;
		setLoadPhase('more');
		setPageNotice(null);
		await continueListing({
			link,
			generation: loadGeneration.current,
			cursor: listing.nextCursor,
			needNames: listing.approvals.length === 0,
		});
	}

	const reload = React.useCallback(
		async (link: OrganizationAdminLink): Promise<void> => {
			const generation = ++loadGeneration.current;
			loading.current = true;
			setLoadPhase('refresh');
			setPageNotice(null);
			const loaded = await listMyMachineSessionApprovals(link).catch(() => unavailableListing);
			if (linkRef.current !== link || generation !== loadGeneration.current) return;
			setListing((current) => {
				if (loaded.kind !== 'loaded' || current.kind !== 'loaded') return loaded;
				const previous = new Map(current.approvals.map((record) => [record.approvalId, record]));
				return {
					...loaded,
					approvals: loaded.approvals.map((record) => {
						const existing = previous.get(record.approvalId);
						return existing === undefined ? record : preferLaterApproval(existing, record);
					}),
				};
			});
			if (loaded.kind === 'loaded' && loaded.approvals.length > 0)
				loadWorkspaceNames(link, generation);
			else setWorkspaceNames(noWorkspaceNames);
			if (
				focusedApprovalId !== undefined &&
				loaded.kind === 'loaded' &&
				loaded.hasMore &&
				!loaded.approvals.some((record) => record.approvalId === focusedApprovalId)
			) {
				setLoadPhase('search');
				await continueListing({
					link,
					generation,
					cursor: loaded.nextCursor,
					target: focusedApprovalId,
					needNames: loaded.approvals.length === 0,
				});
				return;
			}
			loading.current = false;
			setLoadPhase('idle');
		},
		[linkRef, loadWorkspaceNames, focusedApprovalId, continueListing],
	);

	const records = React.useMemo(
		(): readonly SessionActionApprovalCardRecord[] =>
			listing.kind !== 'loaded'
				? []
				: listing.approvals.map((approval) => ({
						kind: 'sessionAction',
						requestId: approval.approvalId,
						workspaceId: approval.workspaceId,
						workspace: workspaceNames.get(approval.workspaceId) ?? approval.workspaceId,
						machineLabel: approval.machineId,
						status: approval.state === 'pending' ? 'waiting' : approval.state,
						subject: approval.subject,
						expiresLabel: formatApprovalDeadline(approval.expiresAt, deadlineTick),
						decidedAt: approval.decidedAt,
						consumedAt: approval.consumedAt,
					})),
		[listing, workspaceNames, deadlineTick],
	);

	const busyRequestIds = React.useMemo(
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
				if (linkRef.current !== link || !props.factorsAvailable) return false;
				const { confirmPasskey } = props;
				let initialError: string | null = null;
				if (confirmPasskey !== undefined) {
					// The passkey first, with no dialog; it opens only when the passkey does not complete.
					const passkeyConfirmed = await confirmPasskey().catch(() => false);
					if (linkRef.current !== link) return false;
					if (passkeyConfirmed) return true;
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
				setListing((current) =>
					current.kind === 'loaded'
						? {
								...current,
								approvals: current.approvals.map((record) =>
									record.approvalId === approvalId
										? preferLaterApproval(record, outcome.approval)
										: record,
								),
							}
						: current,
				);
				break;
			case 'refused':
				setNotice(refusalWords[outcome.reason]);
				if (outcome.reason !== 'secondFactorRequired' && outcome.reason !== 'operationConflict') {
					await reload(link);
				}
				break;
			case 'unavailable':
				setNotice('Central did not answer. Your session decision is safe to send again.');
				break;
			case 'not-confirmed':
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
		searchingFocused: loadPhase === 'search',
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
