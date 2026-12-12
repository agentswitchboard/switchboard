import {
	StepUpConfirmationDialog,
	StepUpConfirmationForm,
	type StepUpMethodView,
	type StepUpPendingMethod,
} from '@agent-collaboration/switchboard-auth-ui';
import type { SessionActionApprovalCardRecord } from '@agent-collaboration/switchboard-auth-ui/approvals';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	Badge,
	Button,
	Input,
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	Textarea,
	toast,
	type SwitchboardDestination,
} from '@agent-collaboration/switchboard-ui';
import { cn } from 'cn';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import { AppShellViews } from './app-shell-views';
import { CeremonyViews } from './ceremony-views';
import { DemoControls } from './demo-controls';
import {
	APPROVALS_QUERY_KEYS,
	browserPrototypeQuery,
	buildNonApprovalsUrlSearch,
	initialViewport,
	type ApprovalsDeepLinkRequest,
	type PrototypeQuery,
} from './prototype-query';
import {
	createInitialPrototypeState,
	DEMO_VIEWER,
	type MachineFixture,
	type PasskeyFixture,
	type PendingConfirmDialog,
	type PrototypeState,
} from './prototype-state';

const DEFAULT_WORKSPACE_NAME = 'ci-runners';
const DEFAULT_WORKSPACE_DESCRIPTION = 'Isolated staging workspace for CI verification';

type SessionActionDecision = 'approve' | 'decline';

/** A session approval decision waiting on the demo's simulated second factor. */
interface PendingSessionStepUp {
	readonly requestId: string;
	readonly decision: SessionActionDecision;
	readonly description: string;
}

/** How long the demo's simulated factor check spins before it answers. */
const SIMULATED_FACTOR_MS = 300;
const PASSKEY_FAILED_WORDS = "Passkey didn't complete — enter a code or try again.";
const CODE_REJECTED_WORDS = "That code wasn't accepted. Check the code and try again, or cancel.";
const stepUpMethodLabels: Readonly<Record<StepUpMethodView, string>> = {
	passkey: 'passkey',
	app: 'app code',
	recovery: 'recovery code',
};

/** What the step-up says it confirms: the decision, its action and its workspace. */
function sessionStepUpDescription(
	request: SessionActionApprovalCardRecord,
	decision: SessionActionDecision,
): string {
	const verb = decision === 'approve' ? 'approving' : 'declining';
	const action = request.subject.kind === 'sessionAdmission' ? 'session admission' : 'full access';
	return `Confirm ${verb} ${action} in ${request.workspace}.`;
}

/** The demo's first state, starting where the URL asked (route and viewport). */
function initialStateFor(query: PrototypeQuery): PrototypeState {
	const initial = createInitialPrototypeState();
	return {
		...initial,
		appRoute: query.route ?? initial.appRoute,
		viewport: initialViewport(query),
	};
}

export function SwitchboardPrototypeApp(): ReactElement {
	// Read once on mount: the URL picks the starting frame, the demo controls take over after.
	const [query] = useState(browserPrototypeQuery);
	const [state, setState] = useState<PrototypeState>(() => initialStateFor(query));
	useEffect((): void => {
		if (state.appRoute === 'approvals' || typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		const leavingApprovals =
			url.searchParams.get('route') === 'approvals' ||
			APPROVALS_QUERY_KEYS.some((key) => url.searchParams.has(key));
		if (!leavingApprovals) return;
		url.search = buildNonApprovalsUrlSearch(url.search, state.appRoute);
		window.history.replaceState(null, '', url);
	}, [state.appRoute]);
	const simulatedPhone = !query.clean && state.viewport === 'phone';
	const [resetVersion, setResetVersion] = useState(0);
	const [mobileNavOpen, setMobileNavOpen] = useState(false);
	const [createSheetOpen, setCreateSheetOpen] = useState(false);
	const [machinesDrawerOpen, setMachinesDrawerOpen] = useState(false);
	const [sheetWsName, setSheetWsName] = useState(DEFAULT_WORKSPACE_NAME);
	const [sheetWsDesc, setSheetWsDesc] = useState(DEFAULT_WORKSPACE_DESCRIPTION);
	const [inspectedMachineId, setInspectedMachineId] = useState<string | null>(null);
	const [approvalsLink, setApprovalsLink] = useState<ApprovalsDeepLinkRequest | null>(null);
	const [confirmDialog, setConfirmDialog] = useState<PendingConfirmDialog | null>(null);
	const [pendingSessionStepUp, setPendingSessionStepUp] = useState<PendingSessionStepUp | null>(
		null,
	);
	const [stepUpMethod, setStepUpMethod] = useState<StepUpMethodView>('passkey');
	const [stepUpPending, setStepUpPending] = useState<StepUpPendingMethod>(null);
	const [stepUpError, setStepUpError] = useState<string | null>(null);
	// The first passkey of each step-up "fails", so the switch to the app code can be seen.
	const [passkeyFailOnce, setPasskeyFailOnce] = useState(true);
	// Bumped whenever a step-up opens or closes, so a simulated check from an earlier one is ignored.
	const stepUpAttempt = useRef(0);
	// The latest step-up, kept rendered while its shelf or dialog animates closed.
	const [shownSessionStepUp, setShownSessionStepUp] = useState<PendingSessionStepUp | null>(null);
	if (pendingSessionStepUp !== null && pendingSessionStepUp !== shownSessionStepUp) {
		setShownSessionStepUp(pendingSessionStepUp);
	}

	const inspectedMachine =
		inspectedMachineId === null
			? null
			: (state.machines.find((machine) => machine.id === inspectedMachineId) ?? null);

	function openApprovals(target: Omit<ApprovalsDeepLinkRequest, 'version'>): void {
		setApprovalsLink((previous) => ({ ...target, version: (previous?.version ?? 0) + 1 }));
		setState((previous) => ({ ...previous, appRoute: 'approvals' }));
	}

	const appendWorkspace = (name: string, description: string): void => {
		const cleanName = name.trim() || DEFAULT_WORKSPACE_NAME;
		const cleanDesc = description.trim();
		setState((prev) => ({
			...prev,
			activeView: null,
			appRoute: 'workspaces',
			workspaces: [
				{
					id: `ws-${String(Date.now())}`,
					name: cleanName,
					description: cleanDesc,
					status: 'active',
					members: [{ ...DEMO_VIEWER, role: 'workspace_manager' }],
					joinRequests: [],
				},
				...prev.workspaces,
			],
			audit: [
				{
					id: `01a22c-${String(Date.now()).slice(-4)}`,
					when: 'just now',
					actor: DEMO_VIEWER.displayName,
					change: 'Workspace created',
					target: cleanName,
				},
				...prev.audit,
			],
		}));
		toast.success(`Workspace "${cleanName}" created`);
	};

	const setQuestionStatus = (
		requestId: string,
		status: 'decided' | 'declined' | 'aborted',
		message: string,
	): void => {
		setState((prev) => ({
			...prev,
			approvalRequests: prev.approvalRequests.map((req) =>
				req.requestId === requestId && req.kind === 'providerQuestion' ? { ...req, status } : req,
			),
		}));
		toast.success(message);
	};

	const requestRevokeMachine = (machine: MachineFixture): void => {
		setInspectedMachineId(null);
		setConfirmDialog({
			title: 'Revoke machine enrollment?',
			targetLabel: machine.label,
			targetId: `${machine.id} · ${machine.enrollmentId}`,
			consequence: 'This immediately disconnects the machine and revokes its workspace access.',
			onConfirm: (): void => {
				setState((prev) => ({
					...prev,
					activeView: null,
					machines: prev.machines.map((item) =>
						item.id === machine.id ? { ...item, state: 'revoked' } : item,
					),
					audit: [
						{
							id: machine.enrollmentId,
							when: 'just now',
							actor: DEMO_VIEWER.displayName,
							change: 'Machine revoked',
							target: machine.id,
						},
						...prev.audit,
					],
				}));
				toast.success(`Revoked ${machine.id}`);
			},
		});
	};

	const openSessionStepUp = (requestId: string, decision: SessionActionDecision): void => {
		const request = state.sessionActionApprovals.find(
			(candidate) => candidate.requestId === requestId && candidate.status === 'waiting',
		);
		if (request === undefined) return;
		stepUpAttempt.current += 1;
		setPendingSessionStepUp({
			requestId,
			decision,
			description: sessionStepUpDescription(request, decision),
		});
		setStepUpMethod('passkey');
		setStepUpError(null);
		setStepUpPending(null);
		setPasskeyFailOnce(state.passkeyBehavior === 'fails-first');
	};

	const closeSessionStepUp = (): void => {
		stepUpAttempt.current += 1;
		setPendingSessionStepUp(null);
		setStepUpPending(null);
		setStepUpError(null);
	};

	/** Settles one waiting session approval once its step-up confirmed, naming the factor used. */
	const settleSessionDecision = (
		requestId: string,
		decision: SessionActionDecision,
		methodLabel: string,
	): void => {
		const decidedAt = new Date().toISOString();
		setState((previous) => ({
			...previous,
			sessionActionApprovals: previous.sessionActionApprovals.map((request) =>
				request.requestId !== requestId || request.status !== 'waiting'
					? request
					: {
							...request,
							status: decision === 'approve' ? 'approved' : 'declined',
							decidedAt,
						},
			),
		}));
		toast.success(
			`${decision === 'approve' ? 'Session approval approved' : 'Session approval declined'} with ${methodLabel}`,
		);
	};

	const settleSessionAction = (pending: PendingSessionStepUp, method: StepUpMethodView): void => {
		settleSessionDecision(pending.requestId, pending.decision, stepUpMethodLabels[method]);
		closeSessionStepUp();
	};

	/** Runs the demo's simulated factor check: `accepted` settles the decision, otherwise it errs. */
	const confirmSessionStepUp = (method: StepUpMethodView, accepted: boolean): void => {
		const pending = pendingSessionStepUp;
		if (pending === null || stepUpPending !== null) return;
		const attempt = stepUpAttempt.current;
		setStepUpError(null);
		setStepUpPending(method);
		window.setTimeout((): void => {
			if (stepUpAttempt.current !== attempt) return;
			if (accepted) {
				settleSessionAction(pending, method);
				return;
			}
			setStepUpPending(null);
			if (method === 'passkey') {
				// As sign-in does: a passkey that did not complete moves straight to the app code.
				setPasskeyFailOnce(false);
				setStepUpError(PASSKEY_FAILED_WORDS);
				setStepUpMethod('app');
				return;
			}
			setStepUpError(CODE_REJECTED_WORDS);
		}, SIMULATED_FACTOR_MS);
	};

	// `inline-card`: the canonical step-up card unfolds above the Approvals inbox, as `/approvals`
	// shows it, one method at a time, passkey first. The last step-up stays rendered while its shelf
	// closes.
	const sessionStepUp =
		shownSessionStepUp === null ? null : (
			<StepUpConfirmationForm
				key={`${shownSessionStepUp.requestId}:${shownSessionStepUp.decision}`}
				heading="Confirm your session decision"
				description={shownSessionStepUp.description}
				pendingMethod={stepUpPending}
				errorMessage={stepUpError}
				noticeTone={stepUpError === PASSKEY_FAILED_WORDS ? 'warning' : 'destructive'}
				showPasskeyOption
				activeMethod={stepUpMethod}
				onActiveMethodChange={(method): void => {
					setStepUpError(null);
					setStepUpMethod(method);
				}}
				onConfirmPasskey={(): void => {
					confirmSessionStepUp('passkey', !passkeyFailOnce);
				}}
				onConfirmAppCode={(code): void => {
					confirmSessionStepUp('app', /^\d{6}$/u.test(code));
				}}
				onConfirmRecoveryCode={(code): void => {
					confirmSessionStepUp('recovery', code.trim().length > 0);
				}}
				showCancel
				onCancel={closeSessionStepUp}
			/>
		);

	const requestRemovePasskey = (passkey: PasskeyFixture): void => {
		setConfirmDialog({
			title: 'Remove passkey?',
			targetLabel: passkey.name,
			targetId: passkey.id,
			consequence: 'You will no longer be able to sign in or confirm actions with this passkey.',
			onConfirm: (): void => {
				setState((prev) => ({
					...prev,
					passkeys: prev.passkeys.filter((item) => item.id !== passkey.id),
				}));
				toast.success(`Removed ${passkey.name}`);
			},
		});
	};

	return (
		<div className="flex min-h-screen w-full flex-col bg-harness">
			{/* Frame-capture mode (`?clean=1`) drops the demo controls so the app fills the window. */}
			{query.clean ? null : (
				<DemoControls
					viewport={state.viewport}
					flow={state.flow}
					stepUpStyle={state.stepUpStyle}
					passkeyBehavior={state.passkeyBehavior}
					onViewport={(viewport): void => {
						setState((prev) => ({ ...prev, viewport }));
					}}
					onFlow={(flow): void => {
						setState((prev) => ({ ...prev, flow }));
					}}
					onStepUpStyle={(stepUpStyle): void => {
						// A step-up waiting in the other style is dropped, never carried across.
						closeSessionStepUp();
						setState((prev) => ({ ...prev, stepUpStyle }));
					}}
					onPasskeyBehavior={(passkeyBehavior): void => {
						setState((prev) => ({ ...prev, passkeyBehavior }));
					}}
					onReset={(): void => {
						setState((prev) => ({
							...createInitialPrototypeState(),
							viewport: prev.viewport,
							stepUpStyle: prev.stepUpStyle,
							passkeyBehavior: prev.passkeyBehavior,
						}));
						setResetVersion((previous) => previous + 1);
						setApprovalsLink(null);
						setMobileNavOpen(false);
						setCreateSheetOpen(false);
						setMachinesDrawerOpen(false);
						setInspectedMachineId(null);
						setConfirmDialog(null);
						closeSessionStepUp();
						setSheetWsName(DEFAULT_WORKSPACE_NAME);
						setSheetWsDesc(DEFAULT_WORKSPACE_DESCRIPTION);
						toast('Demo state reset');
					}}
				/>
			)}

			<div
				className={cn(
					'flex min-w-0 flex-1 justify-center',
					simulatedPhone ? 'items-start px-4 py-7' : 'items-stretch',
				)}
			>
				<div
					data-sb-demo-phone-frame={simulatedPhone ? '' : undefined}
					className={cn(
						'flex min-w-0 flex-col bg-background',
						simulatedPhone
							? 'sb-phone-frame overflow-x-hidden overflow-y-auto border border-border-strong'
							: 'h-full min-h-0 w-full flex-1 overflow-x-clip',
					)}
				>
					{state.flow === 'app' ? (
						<AppShellViews
							key={resetVersion}
							state={state}
							clean={query.clean}
							explicitViewport={query.viewport}
							initialWorkspacesTab={query.workspacesTab ?? 'boards'}
							initialAgentLocation={query.agentLocation ?? 'pane'}
							initialAgentOpen={query.agentOpen}
							approvalsLink={approvalsLink}
							onOpenApprovals={openApprovals}
							onRouteChange={(appRoute): void => {
								setApprovalsLink(null);
								setState((prev) => ({ ...prev, appRoute }));
							}}
							onNavigateFlow={(flow): void => {
								setState((prev) => ({ ...prev, flow }));
							}}
							onOpenMobileNav={(): void => {
								setMobileNavOpen(true);
							}}
							onViewChange={(activeView): void => {
								setState((prev) => ({ ...prev, activeView }));
							}}
							onCreateWorkspaceFromProposal={(input): void => {
								appendWorkspace(input.name, input.description);
							}}
							onOpenCreateWorkspaceSheet={(): void => {
								setCreateSheetOpen(true);
							}}
							onUpdateWorkspace={(workspaceId, update): void => {
								setState((prev) => ({
									...prev,
									workspaces: prev.workspaces.map((workspace) =>
										workspace.id === workspaceId ? update(workspace) : workspace,
									),
								}));
							}}
							onOpenMachinesDrawer={(): void => {
								setMachinesDrawerOpen(true);
							}}
							onInspectMachine={(machineId): void => {
								setMachinesDrawerOpen(false);
								setInspectedMachineId(machineId);
							}}
							onRequestRevokeMachine={requestRevokeMachine}
							onRequestRemovePasskey={requestRemovePasskey}
							onSelectApprovalOption={(requestId, optionId, effect): void => {
								setState((prev) => ({
									...prev,
									approvalRequests: prev.approvalRequests.map((req) =>
										req.requestId === requestId && req.kind === 'providerApproval'
											? {
													...req,
													status:
														effect === 'allow'
															? 'decided'
															: effect === 'abort'
																? 'aborted'
																: 'declined',
													chosenOptionId: optionId,
												}
											: req,
									),
								}));
								toast.success(
									effect === 'allow'
										? `Allowed (option #${String(optionId)})`
										: effect === 'abort'
											? 'Turn aborted'
											: 'Request declined',
								);
							}}
							onSubmitQuestion={(requestId, values): void => {
								setQuestionStatus(
									requestId,
									'decided',
									`Submitted question response (${String(Object.keys(values).length)} fields)`,
								);
							}}
							onDeclineQuestion={(requestId): void => {
								setQuestionStatus(requestId, 'declined', 'Question declined');
							}}
							onAbortQuestion={(requestId): void => {
								setQuestionStatus(requestId, 'aborted', 'Question aborted');
							}}
							onDecideSessionAction={(requestId, decision): void => {
								openSessionStepUp(requestId, decision);
							}}
							onSettleSessionAction={settleSessionDecision}
							sessionStepUpRequestId={shownSessionStepUp?.requestId ?? null}
							sessionStepUp={state.stepUpStyle === 'inline-card' ? sessionStepUp : null}
							sessionStepUpOpen={
								state.stepUpStyle === 'inline-card' && pendingSessionStepUp !== null
							}
							onDecideSessionJoin={(requestId, decision): void => {
								const decidedAt = new Date().toISOString();
								setState((prev) => {
									const request = prev.sessionJoinApproval;
									if (request.requestId !== requestId || request.status !== 'waiting') return prev;
									return {
										...prev,
										sessionJoinApproval: { ...request, status: decision },
										sessionJoinDecidedAt: decidedAt,
									};
								});
							}}
							onToggleDeviceWorkspace={(workspaceId, checked): void => {
								setState((prev) => {
									const selected = prev.deviceApproval.selectedWorkspaceIds.filter(
										(id) => id !== workspaceId,
									);
									return {
										...prev,
										deviceApproval: {
											...prev.deviceApproval,
											selectedWorkspaceIds: checked ? [...selected, workspaceId] : selected,
										},
									};
								});
							}}
							onDecideDevice={(decision): void => {
								setState((prev) => ({
									...prev,
									deviceApproval: { ...prev.deviceApproval, status: decision },
								}));
								toast.success(
									decision === 'approved' ? 'Machine login approved' : 'Machine login denied',
								);
							}}
							onOpenFactorSetup={(tab): void => {
								setState((prev) => ({ ...prev, factorTab: tab, flow: 'stepup' }));
							}}
						/>
					) : (
						<CeremonyViews
							key={state.flow}
							state={state}
							onNavigateFlow={(flow): void => {
								setState((prev) => ({ ...prev, flow }));
							}}
							onFactorEnrolled={(): void => {
								setState((prev) => ({ ...prev, hasFactor: true }));
							}}
							onFactorTabChange={(factorTab): void => {
								setState((prev) => ({ ...prev, factorTab }));
							}}
							onOrganizationCreated={(organizationName): void => {
								setState((prev) => ({ ...prev, organizationName }));
							}}
						/>
					)}
				</div>
			</div>

			<Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
				<SheetContent side="left">
					<SheetHeader>
						<SheetTitle>{state.organizationName}</SheetTitle>
						<SheetDescription>Switchboard navigation</SheetDescription>
					</SheetHeader>
					<nav className="flex flex-col gap-1">
						{(
							[
								'approvals',
								'workspaces',
								'machines',
								'people',
								'security',
							] as const satisfies readonly SwitchboardDestination[]
						).map((route) => (
							<Button
								key={route}
								type="button"
								variant={state.appRoute === route ? 'secondary' : 'ghost'}
								align="start"
								onClick={(): void => {
									setApprovalsLink(null);
									setState((prev) => ({ ...prev, appRoute: route }));
									setMobileNavOpen(false);
								}}
							>
								<span className="capitalize">{route}</span>
							</Button>
						))}
					</nav>
				</SheetContent>
			</Sheet>

			<Sheet open={createSheetOpen} onOpenChange={setCreateSheetOpen}>
				<SheetContent side="right">
					<SheetHeader>
						<SheetTitle>New workspace</SheetTitle>
						<SheetDescription>Organize machines, policies, and approvals.</SheetDescription>
					</SheetHeader>
					<div className="flex flex-col gap-3.5">
						<div className="flex flex-col gap-1.5">
							<label htmlFor="sheet-ws-name" className="text-xs font-medium text-muted-foreground">
								Name
							</label>
							<Input
								id="sheet-ws-name"
								value={sheetWsName}
								onChange={(event): void => {
									setSheetWsName(event.target.value);
								}}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<label htmlFor="sheet-ws-desc" className="text-xs font-medium text-muted-foreground">
								Description
							</label>
							<Textarea
								id="sheet-ws-desc"
								value={sheetWsDesc}
								onChange={(event): void => {
									setSheetWsDesc(event.target.value);
								}}
							/>
						</div>
					</div>
					<SheetFooter>
						<div className="flex flex-1 flex-col">
							<Button
								type="button"
								variant="secondary"
								onClick={(): void => {
									setCreateSheetOpen(false);
								}}
							>
								Cancel
							</Button>
						</div>
						<div className="flex flex-1 flex-col">
							<Button
								type="button"
								onClick={(): void => {
									appendWorkspace(sheetWsName, sheetWsDesc);
									setCreateSheetOpen(false);
								}}
							>
								Create workspace
							</Button>
						</div>
					</SheetFooter>
				</SheetContent>
			</Sheet>

			<Sheet open={machinesDrawerOpen} onOpenChange={setMachinesDrawerOpen}>
				<SheetContent side="right">
					<SheetHeader>
						<SheetTitle>Enrolled Machines ({state.machines.length})</SheetTitle>
						<SheetDescription>Inspect a machine or manage workspace access.</SheetDescription>
					</SheetHeader>
					<div className="flex flex-col gap-3">
						{state.machines.map((machine) => (
							<div
								key={machine.id}
								className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-input p-4"
							>
								<div className="flex items-start justify-between gap-3">
									<div className="min-w-0">
										<div className="truncate text-sm font-semibold text-foreground">
											{machine.label}
										</div>
										<div className="font-mono text-xs text-faint-foreground">{machine.id}</div>
									</div>
									<Badge variant={machine.state === 'connected' ? 'positive' : 'destructive'} dot>
										{machine.state}
									</Badge>
								</div>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex flex-wrap gap-1.5">
										{machine.workspaces.map((wsName) => (
											<Badge key={wsName} variant="neutral">
												{wsName}
											</Badge>
										))}
									</div>
									<Button
										type="button"
										variant="secondary"
										size="sm"
										onClick={(): void => {
											setMachinesDrawerOpen(false);
											setInspectedMachineId(machine.id);
										}}
									>
										Inspect
									</Button>
								</div>
							</div>
						))}
					</div>
				</SheetContent>
			</Sheet>

			<Sheet
				open={inspectedMachine !== null}
				onOpenChange={(open): void => {
					if (!open) {
						setInspectedMachineId(null);
					}
				}}
			>
				<SheetContent side="right">
					{inspectedMachine !== null ? (
						<>
							<SheetHeader>
								<SheetTitle>{inspectedMachine.label}</SheetTitle>
								<SheetDescription>
									<span className="font-mono">{inspectedMachine.id}</span>
								</SheetDescription>
							</SheetHeader>
							<div className="flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-input p-4 text-xs">
								<div className="flex items-center justify-between">
									<span className="text-faint-foreground">Enrollment ID</span>
									<span className="font-mono text-foreground">{inspectedMachine.enrollmentId}</span>
								</div>
								<div className="flex items-center justify-between">
									<span className="text-faint-foreground">Status</span>
									<Badge
										variant={inspectedMachine.state === 'connected' ? 'positive' : 'destructive'}
										dot
									>
										{inspectedMachine.state}
									</Badge>
								</div>
								<div className="flex items-center justify-between">
									<span className="text-faint-foreground">Workspaces</span>
									<span className="text-foreground">{inspectedMachine.workspaces.join(', ')}</span>
								</div>
							</div>
							<SheetFooter>
								<div className="flex flex-1 flex-col gap-2">
									{inspectedMachine.pendingCount > 0 ? (
										<Button
											type="button"
											variant="secondary"
											onClick={(): void => {
												setInspectedMachineId(null);
												openApprovals({ machine: inspectedMachine.id });
											}}
										>
											Review pending approvals
										</Button>
									) : null}
									<Button
										type="button"
										variant="destructive"
										disabled={inspectedMachine.state === 'revoked'}
										onClick={(): void => {
											requestRevokeMachine(inspectedMachine);
										}}
									>
										{inspectedMachine.state === 'revoked' ? 'Revoked' : 'Revoke enrollment…'}
									</Button>
								</div>
							</SheetFooter>
						</>
					) : null}
				</SheetContent>
			</Sheet>

			<AlertDialog
				open={confirmDialog !== null}
				onOpenChange={(open): void => {
					if (!open) {
						setConfirmDialog(null);
					}
				}}
			>
				<AlertDialogContent>
					{confirmDialog !== null ? (
						<>
							<AlertDialogHeader>
								<AlertDialogTitle>{confirmDialog.title}</AlertDialogTitle>
								<AlertDialogDescription>{confirmDialog.consequence}</AlertDialogDescription>
							</AlertDialogHeader>
							<div className="rounded-lg border border-border-subtle bg-input px-3.5 py-2.5">
								<div className="text-sm font-semibold text-foreground">
									{confirmDialog.targetLabel}
								</div>
								<div className="mt-0.5 font-mono text-xs text-faint-foreground">
									{confirmDialog.targetId}
								</div>
							</div>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<AlertDialogAction
									onClick={(): void => {
										confirmDialog.onConfirm();
										setConfirmDialog(null);
									}}
								>
									Confirm
								</AlertDialogAction>
							</AlertDialogFooter>
						</>
					) : null}
				</AlertDialogContent>
			</AlertDialog>

			{/* `dialog`: the step-up dialog opens at once on the passkey, so it can be inspected. */}
			{state.stepUpStyle === 'dialog' && shownSessionStepUp !== null ? (
				<StepUpConfirmationDialog
					key={`${shownSessionStepUp.requestId}:${shownSessionStepUp.decision}`}
					heading="Confirm your session decision"
					description={shownSessionStepUp.description}
					pendingMethod={stepUpPending}
					errorMessage={stepUpError}
					noticeTone={stepUpError === PASSKEY_FAILED_WORDS ? 'warning' : 'destructive'}
					showPasskeyOption
					activeMethod={stepUpMethod}
					onActiveMethodChange={(method): void => {
						setStepUpError(null);
						setStepUpMethod(method);
					}}
					onConfirmPasskey={(): void => {
						confirmSessionStepUp('passkey', !passkeyFailOnce);
					}}
					onConfirmAppCode={(code): void => {
						confirmSessionStepUp('app', /^\d{6}$/u.test(code));
					}}
					onConfirmRecoveryCode={(code): void => {
						confirmSessionStepUp('recovery', code.trim().length > 0);
					}}
					showCancel
					open={pendingSessionStepUp !== null}
					onOpenChange={(open): void => {
						if (!open && stepUpPending === null) closeSessionStepUp();
					}}
				/>
			) : null}
		</div>
	);
}
