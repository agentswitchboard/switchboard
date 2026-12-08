import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import * as React from 'react';

import type {
	OrganizationAdminLink,
	OrganizationAdminPorts,
	PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { formatApprovalDeadline } from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	decideSessionApproval,
	listMyMachineSessionApprovals,
	type SessionApprovalDecisionOutcome,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type {
	PersonSessionApprovalRefusal,
	SessionActionApprovalRecord,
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

interface SessionApprovalsController {
	readonly records: readonly SessionActionApprovalCardRecord[];
	readonly listing: SessionApprovalsState;
	readonly busyRequestIds: ReadonlySet<string>;
	readonly notice: string | null;
	readonly confirmation: ((confirmed: boolean) => void) | null;
	readonly reload: (link: OrganizationAdminLink) => Promise<void>;
	readonly close: (link: OrganizationAdminLink) => void;
	readonly decide: (approvalId: string, decision: SessionActionApprovalDecision) => Promise<void>;
	readonly clearNotice: () => void;
}

/** Loads and settles Central's durable session approvals on the page's existing person link. */
export function useLiveSessionApprovals(props: {
	readonly scope: SessionApprovalScope;
	readonly linkRef: React.RefObject<OrganizationAdminLink | null>;
	readonly now: () => number;
	readonly factorsAvailable: boolean;
}): SessionApprovalsController {
	const { scope, linkRef, now } = props;
	const [listing, setListing] = React.useState<SessionApprovalsState>({ kind: 'loading' });
	const [notice, setNotice] = React.useState<string | null>(null);
	const [confirmation, setConfirmation] = React.useState<((confirmed: boolean) => void) | null>(
		null,
	);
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
		setNotice(null);
		setBusy(false);
		setConfirmation(null);
	}

	const close = React.useCallback((link: OrganizationAdminLink): void => {
		if (decisionLink.current === link) decisionLink.current = null;
		pendingConfirmation.current?.(false);
		pendingConfirmation.current = null;
		retainedDecisions.current.clear();
	}, []);

	const reload = React.useCallback(
		async (link: OrganizationAdminLink): Promise<void> => {
			const generation = ++loadGeneration.current;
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
		},
		[linkRef],
	);

	const records = React.useMemo(
		(): readonly SessionActionApprovalCardRecord[] =>
			listing.kind !== 'loaded'
				? []
				: listing.approvals.map((approval) => ({
						kind: 'sessionAction',
						requestId: approval.approvalId,
						workspaceId: approval.workspaceId,
						workspace: approval.workspaceId,
						machineLabel: approval.machineId,
						status: approval.state === 'pending' ? 'waiting' : approval.state,
						subject: approval.subject,
						expiresLabel: formatApprovalDeadline(approval.expiresAt, now()),
						decidedAt: approval.decidedAt,
						consumedAt: approval.consumedAt,
					})),
		[listing, now],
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
		setNotice(null);
		const outcome = await decideSessionApproval(link, { approvalId, operationId, decision }, () => {
			if (linkRef.current !== link || !props.factorsAvailable) return Promise.resolve(false);
			return new Promise<boolean>((resolve) => {
				pendingConfirmation.current = resolve;
				setConfirmation(() => (confirmed: boolean): void => {
					if (pendingConfirmation.current !== resolve) return;
					pendingConfirmation.current = null;
					setConfirmation(null);
					resolve(confirmed);
				});
			});
		}).catch(() => unavailableDecision);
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
		}
	}

	const clearNotice = (): void => setNotice(null);
	return {
		records,
		listing,
		busyRequestIds,
		notice,
		confirmation,
		reload,
		close,
		decide,
		clearNotice,
	};
}
