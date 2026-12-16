/** @jsxImportSource react */
import {
	SessionJoinApprovalCard,
	SessionJoinUnavailableCard,
	type SessionJoinApprovalRecord,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { Alert, AlertDescription, Button, Skeleton } from '@agent-collaboration/switchboard-ui';
import { ArrowLeftIcon, RefreshCwIcon } from 'lucide-react';
import { useState, useRef, useCallback, useMemo, type ReactElement } from 'react';

import { useMountedRef } from './island-subscriptions';
import type { SessionActionFocusState } from './live-session-approvals';

/**
 * One durable `session_join` approval (D118/D119) as the focused card shows it. The port's adapter
 * maps central's shared durable-action envelope onto it once migration 0028's bindings land.
 */
export type SessionJoinApprovalData = SessionJoinApprovalRecord;

export type SessionJoinApprovalRead =
	| { readonly kind: 'found'; readonly approval: SessionJoinApprovalData }
	/** Missing and hidden requests (including hidden workspaces) answer alike. */
	| { readonly kind: 'not-visible' }
	/** No answer: reading again is safe. */
	| { readonly kind: 'unavailable' };

export type SessionJoinDecisionOutcome =
	| { readonly kind: 'decided'; readonly approval: SessionJoinApprovalData }
	| { readonly kind: 'already-decided'; readonly approval: SessionJoinApprovalData }
	| { readonly kind: 'not-visible' }
	| { readonly kind: 'not-permitted' }
	/** No answer: the same decision, with the same operation ID, is safe to send again. */
	| { readonly kind: 'unavailable' };

export interface SessionJoinDecisionInput {
	readonly operationId: string;
	readonly requestId: string;
	readonly decision: 'approve' | 'decline';
}

/**
 * Central's durable `session_join` approvals. Deciding never asks for a second factor (D121): a
 * signed-in Workspace Manager or Org Owner decides with one tap.
 */
export interface SessionJoinApprovalPort {
	readonly readSessionJoinApproval: (requestId: string) => Promise<SessionJoinApprovalRead>;
	readonly decideSessionJoinApproval: (
		input: SessionJoinDecisionInput,
	) => Promise<SessionJoinDecisionOutcome>;
}

/** Whether the focused ID is one of the person's live approvals (provider approvals, questions). */
export type FocusedLiveApprovalRead = 'visible' | 'not-visible' | 'unavailable';

export interface FocusedApprovalPanelProps {
	readonly focusedApprovalId: string;
	/** Changing organization starts the focus over. */
	readonly organizationId: string;
	readonly sessionJoinApprovalPort?: SessionJoinApprovalPort;
	/** Reads the ID as a live approval; `visible` means the list below now shows it first. */
	readonly readLiveApproval: (requestId: string) => Promise<FocusedLiveApprovalRead>;
	/** Changes on the page's Refresh: the focused request is read from central again. */
	readonly refreshToken?: number;
	/**
	 * The page's own later read (after a decision on it) found the focused live approval no longer
	 * visible: the panel says so instead of pointing at the list.
	 */
	readonly liveApprovalGone?: boolean;
	readonly sessionActionFocus?: SessionActionFocusState;
	readonly onRetrySessionActionFocus?: () => void;
	readonly nextOperationId: () => string;
}

type FocusState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'session-join'; readonly approval: SessionJoinApprovalData }
	| { readonly kind: 'live' }
	| { readonly kind: 'not-visible' }
	| { readonly kind: 'unavailable' };

/** The operation ID a decision was sent with, kept until central answers it. */
interface RetainedDecision {
	readonly requestId: string;
	readonly decision: 'approve' | 'decline';
	readonly operationId: string;
}

const unavailableWords = "This approval couldn't be read from Switchboard right now.";

function decisionNotice(outcome: SessionJoinDecisionOutcome): string | null {
	switch (outcome.kind) {
		case 'decided':
		case 'not-visible':
			return null;
		case 'already-decided':
			return 'This request was already decided.';
		case 'not-permitted':
			return 'You do not have permission to decide this request.';
		case 'unavailable':
			return 'Switchboard did not answer. Your decision is safe to send again.';
		default:
			return outcome satisfies never;
	}
}

/**
 * Which approval `/approvals/<id>` focuses: a durable `session_join` approval first (when its port
 * is wired), otherwise a live approval. Hidden and missing look the same (never disclosing that an
 * ID exists); no answer is its own, retryable state.
 */
async function resolveFocus(props: {
	readonly focusedApprovalId: string;
	readonly sessionJoinApprovalPort: SessionJoinApprovalPort | undefined;
	readonly readLiveApproval: (requestId: string) => Promise<FocusedLiveApprovalRead>;
}): Promise<Exclude<FocusState, { readonly kind: 'loading' }>> {
	const durable: SessionJoinApprovalRead =
		props.sessionJoinApprovalPort === undefined
			? { kind: 'not-visible' }
			: await props.sessionJoinApprovalPort
					.readSessionJoinApproval(props.focusedApprovalId)
					.catch((): SessionJoinApprovalRead => ({ kind: 'unavailable' }));
	if (durable.kind === 'found') return { kind: 'session-join', approval: durable.approval };
	const live = await props
		.readLiveApproval(props.focusedApprovalId)
		.catch((): FocusedLiveApprovalRead => 'unavailable');
	if (live === 'visible') return { kind: 'live' };
	// Without the durable answer, "not visible" cannot be told from "not answered".
	return live === 'unavailable' || durable.kind === 'unavailable'
		? { kind: 'unavailable' }
		: { kind: 'not-visible' };
}

/** The focused approval above the list on `/approvals/<id>` (D118). */
export function FocusedApprovalPanel(props: FocusedApprovalPanelProps): ReactElement {
	const { focusedApprovalId, organizationId, sessionJoinApprovalPort, readLiveApproval } = props;
	const [focus, setFocus] = useState<FocusState>({ kind: 'loading' });
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const refreshToken = props.refreshToken ?? 0;
	const mounted = useMountedRef();
	/** Bumped by every read (new focus, retry or Refresh): an older read's answer is dropped. */
	const focusGeneration = useRef(0);
	/**
	 * Bumped only by a new focus (ID, organization or ports): a decision sent for an earlier focus
	 * is dropped, while a Refresh keeps the decision in flight and its retained operation ID.
	 */
	const identityGeneration = useRef(0);
	const identityReadFor = useRef<unknown[] | null>(null);
	/**
	 * Set once this focus, known as a durable approval, was found not visible; only a new focus
	 * clears it. A decision's late reply or an older read then never brings the card back. A live
	 * approval is never latched: the inbox may show it again, and the panel follows.
	 */
	const revokedForIdentity = useRef(false);
	/** True once this focus was read as a durable `session_join` approval. */
	const durableForIdentity = useRef(false);
	/**
	 * The settled (non-waiting) approval this focus has seen, if any: a later answer that still says
	 * waiting is older and never reopens it. Together with `revokedForIdentity` the focus only moves
	 * forward: waiting, then settled, then not visible. Only a new focus clears it.
	 */
	const settledForIdentity = useRef<SessionJoinApprovalData | null>(null);
	const retainedDecision = useRef<RetainedDecision | null>(null);
	// A new focus (ID, organization or ports) starts over at loading. Reset while rendering, so the
	// first paint already shows it; the section starts the read on commit.
	const [focusedFor, setFocusedFor] = useState({
		focusedApprovalId,
		organizationId,
		sessionJoinApprovalPort,
		readLiveApproval,
	});
	if (
		focusedFor.focusedApprovalId !== focusedApprovalId ||
		focusedFor.organizationId !== organizationId ||
		focusedFor.sessionJoinApprovalPort !== sessionJoinApprovalPort ||
		focusedFor.readLiveApproval !== readLiveApproval
	) {
		setFocusedFor({ focusedApprovalId, organizationId, sessionJoinApprovalPort, readLiveApproval });
		setFocus({ kind: 'loading' });
		setBusy(false);
		setNotice(null);
	}

	const focusRequest = useMemo(
		() => ({ ...focusedFor, attempt, refreshToken }),
		[focusedFor, attempt, refreshToken],
	);
	const attachFocus = useCallback(
		(node: HTMLElement | null) => {
			if (!node) return undefined;
			let active = true;
			const identity = [
				focusedApprovalId,
				organizationId,
				sessionJoinApprovalPort,
				readLiveApproval,
			];
			const previous = identityReadFor.current;
			if (previous === null || identity.some((part, index) => part !== previous[index])) {
				identityReadFor.current = identity;
				identityGeneration.current += 1;
				retainedDecision.current = null;
				revokedForIdentity.current = false;
				durableForIdentity.current = false;
				settledForIdentity.current = null;
			}
			focusGeneration.current += 1;
			const generation = focusGeneration.current;
			void resolveFocus(focusRequest).then((resolved): void => {
				if (!active || generation !== focusGeneration.current) return;
				setFocus(laterFocus(resolved));
			});
			return (): void => {
				active = false;
			};
		},
		[focusedApprovalId, organizationId, sessionJoinApprovalPort, readLiveApproval, focusRequest],
	);

	/**
	 * What an answer may show for this focus. A durable approval only moves forward: once not
	 * visible it stays so, and once settled a waiting answer (an older view) keeps the settled
	 * approval. A live approval simply follows its latest read.
	 */
	function laterFocus(
		resolved: Exclude<FocusState, { readonly kind: 'loading' }>,
	): Exclude<FocusState, { readonly kind: 'loading' }> {
		if (resolved.kind === 'session-join') durableForIdentity.current = true;
		if (resolved.kind === 'not-visible' && durableForIdentity.current)
			revokedForIdentity.current = true;
		if (revokedForIdentity.current) return { kind: 'not-visible' };
		if (resolved.kind !== 'session-join') return resolved;
		if (resolved.approval.status !== 'waiting') {
			settledForIdentity.current = resolved.approval;
			return resolved;
		}
		const settled = settledForIdentity.current;
		return settled === null ? resolved : { kind: 'session-join', approval: settled };
	}

	async function decide(requestId: string, decision: 'approve' | 'decline'): Promise<void> {
		const port = sessionJoinApprovalPort;
		if (port === undefined || busy) return;
		const identity = identityGeneration.current;
		// The same decision after no answer reuses its operation ID, so central answers it once.
		const retained = retainedDecision.current;
		const operationId =
			retained?.requestId === requestId && retained.decision === decision
				? retained.operationId
				: props.nextOperationId();
		retainedDecision.current = { requestId, decision, operationId };
		setBusy(true);
		setNotice(null);
		const readWhenSent = focusGeneration.current;
		const outcome = await port
			.decideSessionJoinApproval({ operationId, requestId, decision })
			.catch((): SessionJoinDecisionOutcome => ({ kind: 'unavailable' }));
		// Only a new focus drops the answer; a Refresh meanwhile does not.
		if (!mounted.current || identity !== identityGeneration.current) return;
		setBusy(false);
		if (outcome.kind !== 'unavailable') retainedDecision.current = null;
		if (outcome.kind === 'not-visible') revokedForIdentity.current = true;
		// A read already found it not visible: a late reply never brings the card back.
		if (revokedForIdentity.current) {
			setFocus({ kind: 'not-visible' });
			return;
		}
		setNotice(decisionNotice(outcome));
		if (outcome.kind !== 'decided' && outcome.kind !== 'already-decided') return;
		// Newer than a read sent before the decision, so that read is dropped; a read started since
		// (a Refresh) is newer still and is left to answer.
		if (focusGeneration.current === readWhenSent) focusGeneration.current += 1;
		setFocus(laterFocus({ kind: 'session-join', approval: outcome.approval }));
	}

	// The page's later read can find a focused live approval gone: then it is simply not visible.
	let shown: FocusState = focus;
	if (focus.kind === 'live' && props.liveApprovalGone === true) shown = { kind: 'not-visible' };
	if (shown.kind !== 'session-join' && shown.kind !== 'live') {
		if (props.sessionActionFocus === 'visible') shown = { kind: 'live' };
		else if (props.sessionActionFocus === 'loading') shown = { kind: 'loading' };
		else if (props.sessionActionFocus === 'unavailable') shown = { kind: 'unavailable' };
	}

	return (
		<section
			ref={attachFocus}
			aria-label="Focused approval"
			data-sb-focused-approval={shown.kind}
			className="flex min-w-0 flex-col gap-3"
		>
			<a
				href="/approvals"
				className="inline-flex items-center gap-1.5 self-start text-sm font-medium text-primary-text hover:underline"
			>
				<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
				<span>Back to all approvals</span>
			</a>
			{notice === null ? null : (
				<div role="status" data-sb-focused-approval-notice="">
					<Alert variant="warning">
						<AlertDescription>{notice}</AlertDescription>
					</Alert>
				</div>
			)}
			{shown.kind === 'loading' ? (
				<div role="region" aria-label="Loading approval" aria-busy="true">
					<Skeleton size="block" />
				</div>
			) : shown.kind === 'session-join' ? (
				<SessionJoinApprovalCard
					request={shown.approval}
					busy={busy}
					onApprove={(requestId): void => {
						void decide(requestId, 'approve');
					}}
					onDecline={(requestId): void => {
						void decide(requestId, 'decline');
					}}
				/>
			) : shown.kind === 'live' ? null : shown.kind === 'not-visible' ? (
				<SessionJoinUnavailableCard />
			) : (
				<div data-sb-focused-approval-unavailable="">
					<Alert variant="destructive">
						<AlertDescription>
							<span>{unavailableWords}</span>
							<Button
								type="button"
								size="xs"
								variant="secondary"
								onClick={(): void => {
									// Starts the focus over: loading now, then the section reads again.
									setFocus({ kind: 'loading' });
									setNotice(null);
									setAttempt((current) => current + 1);
									props.onRetrySessionActionFocus?.();
								}}
							>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" />
								<span>Try again</span>
							</Button>
						</AlertDescription>
					</Alert>
				</div>
			)}
		</section>
	);
}
