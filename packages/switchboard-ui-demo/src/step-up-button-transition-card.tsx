import {
	formatShortId,
	StepUpConfirmationDialog,
	StepUpConfirmationForm,
	type StepUpMethodView,
} from '@agent-collaboration/switchboard-auth-ui';
import {
	ApprovalCardDetails,
	ApprovalCardSurface,
	approvalOutcomeLabel,
	formatSessionMode,
	FilterableWorkspaceBadge,
	useApprovalConfirmation,
	type ApprovalDetailsInteraction,
	type SessionActionApprovalCardRecord,
	type SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import {
	ArmedActionButton,
	Badge,
	StatusBadge,
	type ArmedActionPhase,
	type StatusBadgeTone,
} from '@agent-collaboration/switchboard-ui';
import {
	CheckCircle2Icon,
	CheckIcon,
	ClockIcon,
	KeyRoundIcon,
	ShieldAlertIcon,
	TerminalIcon,
	XCircleIcon,
	XIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';

import type { PasskeyBehavior } from './prototype-state';

type CodeMethod = Exclude<StepUpMethodView, 'passkey'>;

const confirmedMethodLabels: Readonly<Record<StepUpMethodView, string>> = {
	passkey: 'passkey',
	app: 'app code',
	recovery: 'recovery code',
};

/** The code step a passkey that did not complete falls back to, one round per fallback. */
interface CodeFallback {
	readonly decision: SessionActionApprovalDecision;
	readonly method: CodeMethod;
	readonly error: string | null;
	readonly pending: CodeMethod | null;
	/** Bumped each time the fallback opens afresh, so its code form starts empty. */
	readonly round: number;
}

/**
 * The waiting card's step-up beyond what each `ArmedActionButton` holds itself (its own arming):
 * resting, the passkey check of one decision, or the code fallback for one decision.
 */
type StepUpFooterState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'passkey-pending'; readonly decision: SessionActionApprovalDecision }
	| ({ readonly kind: 'code-fallback' } & CodeFallback);

/** How long the demo's simulated factor check spins before it answers. */
const SIMULATED_FACTOR_MS = 300;
const PASSKEY_FAILED_WORDS = "Passkey didn't complete — use a code or retry.";
const CODE_REJECTED_WORDS = "That code wasn't accepted. Check the code and try again.";
const FALLBACK_HEADING = 'Confirm your session decision';

const statusAppearance = {
	approved: { label: 'Approved', variant: 'positive', Icon: CheckCircle2Icon },
	declined: { label: 'Declined', variant: 'destructive', Icon: XCircleIcon },
	expired: { label: 'Expired', variant: 'neutral', Icon: ClockIcon },
	withdrawn: { label: 'Withdrawn', variant: 'neutral', Icon: XCircleIcon },
	superseded: { label: 'Superseded', variant: 'neutral', Icon: ClockIcon },
} satisfies Record<
	Exclude<SessionActionApprovalCardRecord['status'], 'waiting'>,
	{
		readonly label: string;
		readonly variant: StatusBadgeTone;
		readonly Icon: typeof CheckCircle2Icon;
	}
>;

const harnessLabels: Readonly<
	Record<
		Extract<SessionActionApprovalCardRecord['subject'], { kind: 'sessionAdmission' }>['harness'],
		string
	>
> = {
	codex: 'Codex',
	claude: 'Claude Code',
	cursor: 'Cursor',
	antigravity: 'Antigravity',
};

const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A raw UUID reads as its distinguishing tail, the full value on hover; anything else as given. */
function CompactIdentifier(props: { readonly value: string }): ReactElement {
	if (!uuidShape.test(props.value)) return <>{props.value}</>;
	return <span title={props.value}>{formatShortId(props.value)}</span>;
}

interface DetailRow {
	readonly label: string;
	readonly value: ReactNode;
	readonly identifier?: boolean;
}

/** The same title, summary and detail rows `SessionActionApprovalCard` shows for this request. */
function requestDetails(request: SessionActionApprovalCardRecord): {
	readonly title: string;
	readonly summary: string;
	readonly rows: readonly DetailRow[];
} {
	const { subject } = request;
	const context: readonly DetailRow[] = [
		{ label: 'Machine', value: <CompactIdentifier value={request.machineLabel} /> },
		{ label: 'Workspace', value: <span title={request.workspaceId}>{request.workspace}</span> },
	];
	if (subject.kind === 'sessionAdmission') {
		const harness = harnessLabels[subject.harness];
		return {
			title: 'Admit local chat session to workspace?',
			summary: `Session admission · ${harness}`,
			rows: [
				{ label: 'Harness', value: harness },
				{
					label: 'Session ID',
					value: <CompactIdentifier value={subject.agentSessionId} />,
					identifier: true,
				},
				...context,
			],
		};
	}
	const { target } = subject;
	const mode = formatSessionMode(target.mode);
	const targetRows: readonly DetailRow[] =
		target.kind === 'createSession'
			? [
					{ label: 'Action', value: 'Create session' },
					{ label: 'Endpoint', value: target.endpointId, identifier: true },
					{ label: 'Mode', value: mode, identifier: mode === target.mode },
					{
						label: 'Operation ID',
						value: <CompactIdentifier value={target.operationId} />,
						identifier: true,
					},
				]
			: [
					{ label: 'Action', value: 'Elevate session' },
					{ label: 'Mode', value: mode, identifier: mode === target.mode },
					{
						label: 'Session ID',
						value: <CompactIdentifier value={target.agentSessionId} />,
						identifier: true,
					},
					{
						label: 'Central session',
						value: <CompactIdentifier value={target.centralSessionId} />,
						identifier: true,
					},
				];
	return {
		title:
			target.kind === 'createSession'
				? 'Allow full access for new session?'
				: 'Elevate running session to full access?',
		summary:
			target.kind === 'createSession'
				? 'Full access · Create session'
				: 'Full access · Elevate session',
		rows: [
			...targetRows,
			...context,
			...(subject.requestedBySessionId === null
				? []
				: [
						{
							label: 'Requested by',
							value: <CompactIdentifier value={subject.requestedBySessionId} />,
							identifier: true,
						},
					]),
			...(subject.note === null ? [] : [{ label: 'Note', value: subject.note }]),
		],
	};
}

export interface StepUpButtonTransitionCardProps extends ApprovalDetailsInteraction {
	readonly request: SessionActionApprovalCardRecord;
	readonly passkeyBehavior: PasskeyBehavior;
	/** Where the code fallback opens when a passkey does not complete. */
	readonly fallbackMode: 'card' | 'dialog';
	readonly onSelectWorkspace: (workspaceId: string) => void;
	/** The decision, once its step-up confirmed, with the factor that confirmed it. */
	readonly onSettle: (
		requestId: string,
		decision: SessionActionApprovalDecision,
		methodLabel: string,
	) => void;
}

/**
 * A session approval whose step-up starts on its own buttons: the chosen decision arms in place
 * (`ArmedActionButton`) and its second press confirms with a passkey. Only when the passkey does
 * not complete does the one canonical step-up card open, inside this card or as a dialog. The card
 * stays mounted through settlement, so the real confirmation pop and collapse play.
 */
export function StepUpButtonTransitionCard(props: StepUpButtonTransitionCardProps): ReactElement {
	const { request } = props;
	const details = requestDetails(request);
	const fullAccess = request.subject.kind === 'sessionFullAccess';
	const KindIcon = fullAccess ? ShieldAlertIcon : TerminalIcon;
	const status = request.status === 'waiting' ? null : statusAppearance[request.status];
	const actionsDisabled = status !== null;
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: status !== null,
		decidedAction: request.status,
		collapseDelayMs: props.collapseDelayMs,
	});

	const [footer, setFooter] = useState<StepUpFooterState>({ kind: 'idle' });
	// Show the caption only once the second press can confirm.
	const [armedDecision, setArmedDecision] = useState<SessionActionApprovalDecision | null>(null);
	// The latest fallback stays rendered while its shelf or dialog closes, so it animates out.
	const [shownFallback, setShownFallback] = useState<CodeFallback | null>(null);
	const currentFallback: CodeFallback | null = footer.kind === 'code-fallback' ? footer : null;
	if (currentFallback !== null && currentFallback !== shownFallback) {
		setShownFallback(currentFallback);
	}

	// The first passkey this card tries fails under `fails-first`; later ones pass.
	const passkeyTries = useRef(0);
	const fallbackRounds = useRef(0);
	// Bumped on cancel and unmount, so a simulated check from an abandoned step-up is ignored.
	const attempt = useRef(0);
	useEffect((): (() => void) => {
		return (): void => {
			attempt.current += 1;
		};
	}, []);

	const onDeclinePhase = useCallback((phase: ArmedActionPhase): void => {
		setArmedDecision((current) =>
			phase === 'armed' ? 'decline' : current === 'decline' ? null : current,
		);
	}, []);
	const onApprovePhase = useCallback((phase: ArmedActionPhase): void => {
		setArmedDecision((current) =>
			phase === 'armed' ? 'approve' : current === 'approve' ? null : current,
		);
	}, []);

	const afterSimulatedCheck = (answer: () => void): void => {
		const started = attempt.current;
		window.setTimeout((): void => {
			if (attempt.current === started) answer();
		}, SIMULATED_FACTOR_MS);
	};

	const settle = (decision: SessionActionApprovalDecision, method: StepUpMethodView): void => {
		confirmation.selectAction(decision === 'approve' ? 'approved' : 'declined');
		setFooter({ kind: 'idle' });
		props.onSettle(request.requestId, decision, confirmedMethodLabels[method]);
	};

	const cancel = (): void => {
		attempt.current += 1;
		setFooter({ kind: 'idle' });
	};

	/** Runs inside the armed button's (or the Passkey switch's) click: a fresh user gesture. */
	const confirmWithPasskey = (decision: SessionActionApprovalDecision): void => {
		const fails = props.passkeyBehavior === 'fails-first' && passkeyTries.current === 0;
		passkeyTries.current += 1;
		setFooter({ kind: 'passkey-pending', decision });
		afterSimulatedCheck((): void => {
			if (!fails) {
				settle(decision, 'passkey');
				return;
			}
			fallbackRounds.current += 1;
			setFooter({
				kind: 'code-fallback',
				decision,
				method: 'app',
				error: PASSKEY_FAILED_WORDS,
				pending: null,
				round: fallbackRounds.current,
			});
		});
	};

	const confirmWithCode = (fallback: CodeFallback, method: CodeMethod, code: string): void => {
		const accepted = method === 'app' ? /^\d{6}$/u.test(code) : code.trim().length > 0;
		setFooter({ kind: 'code-fallback', ...fallback, method, error: null, pending: method });
		afterSimulatedCheck((): void => {
			if (accepted) {
				settle(fallback.decision, method);
				return;
			}
			setFooter({
				kind: 'code-fallback',
				...fallback,
				method,
				error: CODE_REJECTED_WORDS,
				pending: null,
			});
		});
	};

	/** Names what the fallback confirms, rather than repeating how to confirm it. */
	const fallbackDescription = (decision: SessionActionApprovalDecision): string =>
		`Confirm ${decision === 'approve' ? 'approving' : 'declining'} ${fullAccess ? 'full access' : 'session admission'} in ${request.workspace}.`;

	/** A method switch inside the fallback: `Passkey` retries at once, closing the fallback. */
	const switchFallbackMethod = (fallback: CodeFallback, method: StepUpMethodView): void => {
		if (method === 'passkey') {
			confirmWithPasskey(fallback.decision);
			return;
		}
		setFooter({ kind: 'code-fallback', ...fallback, method, error: null });
	};

	const passkeyPendingFor = (decision: SessionActionApprovalDecision): boolean =>
		footer.kind === 'passkey-pending' && footer.decision === decision;
	const otherDecisionBusy = (decision: SessionActionApprovalDecision): boolean =>
		footer.kind === 'passkey-pending' && footer.decision !== decision;
	// In card mode the unfolded fallback replaces the action row, so two footers never stack.
	const actionRowReplaced = props.fallbackMode === 'card' && footer.kind === 'code-fallback';
	const caption =
		footer.kind === 'code-fallback'
			? 'Complete verification in the dialog.'
			: armedDecision === 'decline'
				? 'Decline with your passkey to finish.'
				: armedDecision === 'approve'
					? 'Confirm with your passkey to finish.'
					: null;

	return (
		<ApprovalCardSurface
			surface={props.surface}
			data-sb-approval-card={request.requestId}
			data-sb-approval-kind={request.subject.kind}
			data-sb-approval-status={request.status}
			data-sb-step-up-footer={footer.kind}
		>
			<ApprovalCardDetails
				surface={props.surface}
				keepDecidedExpanded={props.keepDecidedExpanded}
				outcomeDetail={props.outcomeDetail}
				key={request.requestId}
				requestId={request.requestId}
				detailsExpanded={props.detailsExpanded}
				onDetailsExpandedChange={props.onDetailsExpandedChange}
				collapsePhase={confirmation.collapsePhase}
				decided={
					status === null
						? undefined
						: {
								outcomeLabel: approvalOutcomeLabel(request),
								status: (
									<StatusBadge tone={status.variant}>
										<status.Icon className="size-3.5" aria-hidden="true" />
										<span>{status.label}</span>
									</StatusBadge>
								),
								workspace: (
									<FilterableWorkspaceBadge label={request.workspace} title={request.workspaceId} />
								),
								summary: details.summary,
								decidedAt: request.decidedAt ?? undefined,
							}
				}
				waitingHeader={
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-1.5">
							<Badge variant={fullAccess ? 'warning' : 'neutral'}>
								<KindIcon className="size-3.5" aria-hidden="true" />
								<span>{fullAccess ? 'Full access' : 'Session admission'}</span>
							</Badge>
							<FilterableWorkspaceBadge
								label={request.workspace}
								title={request.workspaceId}
								onSelect={(): void => {
									props.onSelectWorkspace(request.workspaceId);
								}}
							/>
						</div>
						<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
					</div>
				}
			>
				<div
					className={
						props.surface === 'pane' ? 'flex flex-col gap-4' : 'flex flex-col gap-3.5 pt-3.5'
					}
				>
					<h2 className="text-base font-semibold tracking-tight text-foreground">
						{details.title}
					</h2>
					{props.metaLine}
					<dl className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						{details.rows.map(({ label, value, identifier }) => (
							<div key={label} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
								<dt className="shrink-0 text-faint-foreground">{label}</dt>
								<dd
									className={
										identifier
											? 'min-w-0 text-right font-mono break-all'
											: 'min-w-0 text-right wrap-anywhere whitespace-pre-wrap'
									}
								>
									{value}
								</dd>
							</div>
						))}
					</dl>
					{(status === null || confirmation.confirmedAction !== undefined) && !actionRowReplaced ? (
						<div className="flex flex-col items-end gap-2 border-t border-border-subtle pt-3">
							{caption !== null ? (
								<p className="text-right text-xs text-muted-foreground">{caption}</p>
							) : null}
							<div className="flex flex-nowrap items-center justify-end gap-2">
								<ArmedActionButton
									label="Decline"
									armedLabel="Decline with passkey"
									pendingLabel="Confirming…"
									confirmedLabel="Declined"
									variant="destructive-outline"
									armedVariant="destructive"
									tone="destructive"
									size="sm"
									icon={<XIcon className="size-3.5" aria-hidden="true" />}
									armedIcon={<KeyRoundIcon className="size-3.5" aria-hidden="true" />}
									pending={passkeyPendingFor('decline')}
									confirmState={confirmation.stateFor('declined')}
									disabled={
										actionsDisabled ||
										otherDecisionBusy('decline') ||
										footer.kind === 'code-fallback'
									}
									onPhaseChange={onDeclinePhase}
									onConfirm={(): void => {
										confirmWithPasskey('decline');
									}}
								/>
								<ArmedActionButton
									label={fullAccess ? 'Approve full access' : 'Approve admission'}
									armedLabel="Confirm with passkey"
									pendingLabel="Confirming…"
									confirmedLabel="Approved"
									variant={fullAccess ? 'warning' : 'positive'}
									armedVariant={fullAccess ? 'warning-solid' : 'default'}
									tone="positive"
									size="sm"
									icon={<CheckIcon className="size-3.5" aria-hidden="true" />}
									armedIcon={<KeyRoundIcon className="size-3.5" aria-hidden="true" />}
									pending={passkeyPendingFor('approve')}
									confirmState={confirmation.stateFor('approved')}
									disabled={
										actionsDisabled ||
										otherDecisionBusy('approve') ||
										footer.kind === 'code-fallback'
									}
									onPhaseChange={onApprovePhase}
									onConfirm={(): void => {
										confirmWithPasskey('approve');
									}}
								/>
							</div>
						</div>
					) : null}
				</div>
				{/* Outside the gapped column, so a closed shelf leaves no space under the footer. */}
				{props.fallbackMode === 'card' ? (
					<div
						className="sb-step-up-shelf"
						data-open={currentFallback === null ? 'false' : 'true'}
						aria-hidden={currentFallback === null}
						inert={currentFallback === null}
					>
						<div className="sb-step-up-shelf-inner">
							{shownFallback === null ? null : (
								<div className="pt-3.5">
									<StepUpConfirmationForm
										key={shownFallback.round}
										heading={FALLBACK_HEADING}
										description={fallbackDescription(shownFallback.decision)}
										pendingMethod={shownFallback.pending}
										errorMessage={shownFallback.error}
										noticeTone={
											shownFallback.error === PASSKEY_FAILED_WORDS ? 'warning' : 'destructive'
										}
										showPasskeyOption
										activeMethod={shownFallback.method}
										onActiveMethodChange={(method): void => {
											switchFallbackMethod(shownFallback, method);
										}}
										onConfirmPasskey={(): void => {
											confirmWithPasskey(shownFallback.decision);
										}}
										onConfirmAppCode={(code): void => {
											confirmWithCode(shownFallback, 'app', code);
										}}
										onConfirmRecoveryCode={(code): void => {
											confirmWithCode(shownFallback, 'recovery', code);
										}}
										surface="recessed"
										showCancel
										onCancel={cancel}
									/>
								</div>
							)}
						</div>
					</div>
				) : null}
			</ApprovalCardDetails>
			{props.fallbackMode === 'dialog' && shownFallback !== null ? (
				<StepUpConfirmationDialog
					key={shownFallback.round}
					heading={FALLBACK_HEADING}
					description={fallbackDescription(shownFallback.decision)}
					pendingMethod={shownFallback.pending}
					errorMessage={shownFallback.error}
					noticeTone={shownFallback.error === PASSKEY_FAILED_WORDS ? 'warning' : 'destructive'}
					showPasskeyOption
					activeMethod={shownFallback.method}
					onActiveMethodChange={(method): void => {
						switchFallbackMethod(shownFallback, method);
					}}
					onConfirmPasskey={(): void => {
						confirmWithPasskey(shownFallback.decision);
					}}
					onConfirmAppCode={(code): void => {
						confirmWithCode(shownFallback, 'app', code);
					}}
					onConfirmRecoveryCode={(code): void => {
						confirmWithCode(shownFallback, 'recovery', code);
					}}
					showCancel
					open={currentFallback !== null}
					onOpenChange={(open): void => {
						if (!open) cancel();
					}}
				/>
			) : null}
		</ApprovalCardSurface>
	);
}
