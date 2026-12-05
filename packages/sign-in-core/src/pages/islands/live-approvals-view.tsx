/** @jsxImportSource react */
import {
	ApprovalsHomeView,
	M2ApprovalsInboxView,
	type M2DecideCallRequest,
	type PendingMachineLoginRow,
} from '@agent-collaboration/switchboard-auth-ui';
import { Alert, AlertDescription, Button, Skeleton } from '@agent-collaboration/switchboard-ui';
import { RefreshCwIcon } from 'lucide-react';
import * as React from 'react';

import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	loadPersonApprovals,
	mapM2DecideAnswerToWireAnswer,
	mapWireRequestViewToApprovalRecord,
	readPersonApprovalView,
	submitPersonApprovalDecision,
	type PersonApprovalDecisionOutcome,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export interface LiveApprovalsViewProps {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly personLink: PersonLinkCallPorts;
	readonly canApproveMachines: boolean;
	readonly pendingLogins: readonly PendingMachineLoginRow[];
	readonly isPhone?: boolean;
	/** The clock that labels each request's remaining time; injected so tests fix it. */
	readonly now?: () => number;
	/** Central's waiting approvals, so the shell's badge can count them with machine logins. */
	readonly onWaitingCountChange?: (count: number) => void;
}

type CentralApprovalsState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'loaded'; readonly views: readonly WireApprovalRequestView[] }
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'unavailable' };

/** The operation ID a request's decision was sent with, kept until central answers it. */
interface RetainedDecision {
	readonly answerKey: string;
	readonly operationId: string;
}

const notPermittedWords = 'You do not have permission to decide approvals in this organization.';
const unavailableWords = 'Approvals are unavailable right now. Refresh to try again.';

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

/**
 * `/approvals`: the person's approvals from central over one person link for the active
 * organization, decided with one tap, above the machine logins sign-in holds itself.
 */
export function LiveApprovalsView(props: LiveApprovalsViewProps): React.ReactElement {
	const { organizationId, personLink, onWaitingCountChange } = props;
	const now = props.now ?? Date.now;
	const [central, setCentral] = React.useState<CentralApprovalsState>({ kind: 'loading' });
	const [refreshing, setRefreshing] = React.useState(true);
	const [notice, setNotice] = React.useState<string | null>(null);
	const [busyRequestIds, setBusyRequestIds] = React.useState<ReadonlySet<string>>(new Set());
	const linkRef = React.useRef<OrganizationAdminLink | null>(null);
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
	}

	/** Loads central's approvals on `link`; the caller marks the view as refreshing first. */
	const reload = React.useCallback(async (link: OrganizationAdminLink): Promise<void> => {
		loadGeneration.current += 1;
		const generation = loadGeneration.current;
		const loaded = await loadPersonApprovals({ link, filter: 'all' });
		if (generation !== loadGeneration.current || linkRef.current !== link) return;
		setRefreshing(false);
		setCentral(loaded.kind === 'loaded' ? { kind: 'loaded', views: loaded.views } : loaded);
	}, []);

	React.useEffect(() => {
		const link = createOrganizationAdminLink({ organizationId, ports: personLink });
		linkRef.current = link;
		retainedDecisions.current.clear();
		void reload(link);
		return (): void => {
			link.close();
			if (linkRef.current === link) linkRef.current = null;
		};
	}, [organizationId, personLink, reload]);

	const views = central.kind === 'loaded' ? central.views : null;
	const waitingCount =
		views === null ? 0 : views.filter((view) => view.state.kind === 'waiting').length;
	React.useEffect(() => {
		onWaitingCountChange?.(waitingCount);
	}, [waitingCount, onWaitingCountChange]);

	const records = React.useMemo(
		() =>
			views === null ? [] : views.map((view) => mapWireRequestViewToApprovalRecord(view, now())),
		[views, now],
	);

	async function rereadRequest(link: OrganizationAdminLink, requestId: string): Promise<void> {
		const read = await readPersonApprovalView({ link, requestId });
		if (linkRef.current !== link) return;
		if (read.kind !== 'visible' && read.kind !== 'not-visible') return;
		setCentral((current) => {
			if (current.kind !== 'loaded') return current;
			return {
				kind: 'loaded',
				views:
					read.kind === 'visible'
						? current.views.map((view) => (view.requestId === requestId ? read.view : view))
						: current.views.filter((view) => view.requestId !== requestId),
			};
		});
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
		switch (outcome.kind) {
			case 'savedDecision':
			case 'alreadyDecided':
			case 'tooLate':
			case 'notVisible':
				await rereadRequest(link, request.requestId);
				return;
			case 'invalid':
			case 'operationConflict':
			case 'not-permitted':
			case 'unavailable':
				return;
			default:
				return outcome satisfies never;
		}
	}

	const showMachineLogins = props.canApproveMachines || props.pendingLogins.length > 0;
	const centralWords =
		central.kind === 'not-permitted'
			? notPermittedWords
			: central.kind === 'unavailable'
				? unavailableWords
				: null;
	const shownWords = notice ?? centralWords;

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<div className="flex flex-col gap-3">
				<div className="flex items-center justify-end gap-2">
					<Button
						type="button"
						size="xs"
						variant="secondary"
						disabled={refreshing}
						onClick={(): void => {
							const link = linkRef.current;
							if (link === null) return;
							setNotice(null);
							setRefreshing(true);
							void reload(link);
						}}
					>
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						<span>Refresh</span>
					</Button>
				</div>
				<div
					role="status"
					aria-live="polite"
					data-sb-live-approvals-status=""
					className="empty:hidden"
				>
					{shownWords === null ? null : (
						<Alert variant="warning">
							<AlertDescription>{shownWords}</AlertDescription>
						</Alert>
					)}
				</div>
				{central.kind === 'loading' ? (
					<div
						role="region"
						aria-label="Loading approvals"
						aria-busy="true"
						className="flex flex-col gap-3"
					>
						<Skeleton size="lg" />
						<Skeleton size="block" />
						<Skeleton size="block" />
					</div>
				) : central.kind === 'loaded' ? (
					<M2ApprovalsInboxView
						organizationId={organizationId}
						organizationName={props.organizationName}
						requests={records}
						nextOperationId={personLink.nextId}
						allowAbort={false}
						busyRequestIds={busyRequestIds}
						onDecide={(request): void => {
							void decide(request);
						}}
						{...(props.isPhone === undefined ? {} : { isPhone: props.isPhone })}
					/>
				) : null}
			</div>
			{showMachineLogins ? (
				<section aria-label="Machine logins">
					<ApprovalsHomeView
						organizationName={props.organizationName}
						canApproveMachines={props.canApproveMachines}
						pendingLogins={props.pendingLogins}
					/>
				</section>
			) : null}
		</div>
	);
}
