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
import { useState, type ReactElement } from 'react';

import { AppShellViews } from './app-shell-views';
import { CeremonyViews } from './ceremony-views';
import { FontLabView } from './font-lab-view';
import { PrototypeSidebar } from './prototype-sidebar';
import {
	createInitialPrototypeState,
	type FontPreset,
	type MachineFixture,
	type PasskeyFixture,
	type PendingConfirmDialog,
	type PrototypeState,
} from './prototype-state';

const FONT_CLASS_MAP: Readonly<Record<FontPreset, string>> = {
	native: 'sb-font-native',
	geist: 'sb-font-geist',
	inter: 'sb-font-inter',
	plex: 'sb-font-plex',
};

export function SwitchboardPrototypeApp(): ReactElement {
	const [state, setState] = useState<PrototypeState>(createInitialPrototypeState);
	const [mobileNavOpen, setMobileNavOpen] = useState(false);
	const [createSheetOpen, setCreateSheetOpen] = useState(false);
	const [machinesDrawerOpen, setMachinesDrawerOpen] = useState(false);
	const [sheetWsName, setSheetWsName] = useState('ci-runners');
	const [sheetWsDesc, setSheetWsDesc] = useState('Isolated staging workspace for CI verification');
	const [inspectedMachineId, setInspectedMachineId] = useState<string | null>(null);
	const [confirmDialog, setConfirmDialog] = useState<PendingConfirmDialog | null>(null);

	const inspectedMachine =
		inspectedMachineId === null
			? null
			: (state.machines.find((machine) => machine.id === inspectedMachineId) ?? null);

	const appendWorkspace = (name: string, description: string): void => {
		const cleanName = name.trim() || 'ci-runners';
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
				},
				...prev.workspaces,
			],
			audit: [
				{
					id: `01a22c-${String(Date.now()).slice(-4)}`,
					when: 'just now',
					actor: 'shravan',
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
							actor: 'shravan',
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
		<div className="flex min-h-screen w-full bg-harness">
			<PrototypeSidebar
				state={state}
				onHide={(): void => {
					setState((prev) => ({ ...prev, sidebarHidden: true }));
				}}
				onShow={(): void => {
					setState((prev) => ({ ...prev, sidebarHidden: false }));
				}}
				onViewport={(viewport): void => {
					setState((prev) => ({ ...prev, viewport }));
				}}
				onFontPreset={(fontPreset): void => {
					setState((prev) => ({ ...prev, fontPreset }));
				}}
				onFlow={(flow): void => {
					setState((prev) => ({ ...prev, flow }));
				}}
				onPasskeySim={(passkeySim): void => {
					setState((prev) => ({ ...prev, passkeySim }));
				}}
				onTurnstileVisible={(turnstileVisible): void => {
					setState((prev) => ({ ...prev, turnstileVisible }));
				}}
				onHasFactor={(hasFactor): void => {
					setState((prev) => ({ ...prev, hasFactor }));
				}}
				onInboxMode={(inboxMode): void => {
					setState((prev) => ({ ...prev, inboxMode }));
				}}
				onShowOAuthHint={(showOAuthHint): void => {
					setState((prev) => ({ ...prev, showOAuthHint }));
				}}
				onReset={(): void => {
					setState((prev) => ({
						...createInitialPrototypeState(),
						flow: prev.flow,
						fontPreset: prev.fontPreset,
						viewport: prev.viewport,
						sidebarHidden: prev.sidebarHidden,
					}));
					toast('Prototype state reset');
				}}
			/>

			<div
				className={cn(
					'flex min-h-screen flex-1 justify-center bg-harness',
					state.viewport === 'phone' ? 'items-start px-4 py-7' : 'items-stretch',
				)}
			>
				<div
					className={cn(
						FONT_CLASS_MAP[state.fontPreset],
						'flex flex-col overflow-x-hidden bg-background',
						state.viewport === 'phone'
							? 'sb-phone-frame overflow-y-auto border border-border-strong'
							: 'min-h-screen w-full',
					)}
				>
					{state.flow === 'fonts' ? (
						<FontLabView
							activeFont={state.fontPreset}
							onSelectFont={(fontPreset): void => {
								setState((prev) => ({ ...prev, fontPreset }));
							}}
							onPreviewInApp={(fontPreset, flow): void => {
								setState((prev) => ({ ...prev, fontPreset, flow }));
							}}
						/>
					) : state.flow === 'app' ? (
						<AppShellViews
							state={state}
							onRouteChange={(appRoute): void => {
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
							onDecideUnprovenCall={(requestId, decision): void => {
								setState((prev) => ({
									...prev,
									approvalRequests: prev.approvalRequests.map((req) =>
										req.requestId === requestId && req.kind === 'unprovenCall'
											? {
													...req,
													status:
														decision === 'allow'
															? 'decided'
															: decision === 'abort'
																? 'aborted'
																: 'declined',
													decision,
												}
											: req,
									),
								}));
								toast.success(
									decision === 'allow'
										? 'Session call allowed'
										: decision === 'abort'
											? 'Session call aborted'
											: 'Session call declined',
								);
							}}
							onSelectDeviceWorkspace={(workspaceId): void => {
								setState((prev) => ({
									...prev,
									deviceApproval: { ...prev.deviceApproval, selectedWorkspaceId: workspaceId },
								}));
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
								<div className="flex flex-1 flex-col">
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
		</div>
	);
}
