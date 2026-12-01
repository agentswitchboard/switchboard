/** @jsxImportSource react */
import { ConfirmSecondFactorStep } from '@agent-collaboration/auth-ui';
import {
	Alert,
	AlertDescription,
	AlertTitle,
	Badge,
	Button,
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
	Field,
	FieldDescription,
	FieldLabel,
	Input,
	Skeleton,
} from '@agent-collaboration/tool-access-ui/server';
import { Checkbox } from '@agent-collaboration/tool-access-ui/ui/checkbox';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@agent-collaboration/tool-access-ui/ui/table';
import { Cpu, Laptop } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import type { DeviceApprovalPageState } from '#sign-in-core/contracts/device-approval-state';
import { formatDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import {
	deviceDeniedCopy,
	deviceRefusalCopy,
	type DeviceOutcomeCopy,
} from '#sign-in-core/pages/device-approval-copy';
import {
	listActiveOrganizationWorkspaces,
	type ActiveWorkspaceListing,
} from '#sign-in-core/pages/islands/device-approval-workspaces';
import {
	deviceDecisionOutcome,
	type DeviceDecisionOutcome,
} from '#sign-in-core/pages/islands/device-decision-outcome';
import {
	createOrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';

type Decision = 'approve' | 'deny';
type ReviewPhase =
	| { readonly kind: 'ready' }
	| { readonly kind: 'sending'; readonly decision: Decision }
	| {
			readonly kind: 'outcome';
			readonly decision: Decision;
			readonly outcome: DeviceDecisionOutcome;
	  };

/** How the page runs. The server's no-script fallback sends nothing and lists nothing. */
export type DeviceApprovalMode =
	| { readonly kind: 'fallback' }
	| {
			readonly kind: 'interactive';
			/** The person's own link to central, which lists the workspaces to pick from. */
			readonly personLink: PersonLinkCallPorts;
			readonly onSessionEnded: (path: string) => void;
			/** Sign-in's passkey confirmation, offered when the decision needs a recent factor. */
			readonly confirmPasskey?: () => Promise<boolean>;
	  };

type ReviewState = Extract<DeviceApprovalPageState, { kind: 'review' | 'recovering' }>;

/** The workspaces offered for selection: listed by the browser once the page is interactive. */
type WorkspaceChoices = { readonly kind: 'loading' } | ActiveWorkspaceListing;

export function DeviceApproval(props: {
	readonly state: DeviceApprovalPageState;
	readonly mode: DeviceApprovalMode;
}): ReactElement {
	const { state } = props;
	switch (state.kind) {
		case 'enter':
			return (
				<>
					<Card>
						<form method="get" action="/device" className="flex flex-col gap-4">
							<CardContent>
								<Field>
									<FieldLabel htmlFor="device-code-entry">Code shown on your machine</FieldLabel>
									<Input id="device-code-entry" name="user_code" autoComplete="off" required />
								</Field>
							</CardContent>
							<CardFooter>
								<Button type="submit">Continue</Button>
							</CardFooter>
						</form>
					</Card>
					{state.pending.length > 0 && (
						<Card>
							<CardHeader>
								<CardTitle>Pending logins</CardTitle>
							</CardHeader>
							<CardContent>
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Machine</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Action</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{state.pending.map(({ userCode, machineLabel }) => (
											<TableRow key={userCode}>
												<TableCell>{machineLabel}</TableCell>
												<TableCell>
													<Badge variant="outline">Waiting for approval</Badge>
												</TableCell>
												<TableCell>
													<Button
														variant="outline"
														nativeButton={false}
														render={
															<a href={`/device?user_code=${encodeURIComponent(userCode)}`} />
														}
													>
														Review
													</Button>
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</CardContent>
						</Card>
					)}
				</>
			);
		case 'review':
		case 'recovering':
			return <ReviewDeviceApproval mode={props.mode} state={state} />;
		case 'approved':
			return <ApprovedDevice label={state.machineLabel} organization={state.organizationName} />;
		case 'refused':
			return (
				<DecisionMessage
					copy={deviceRefusalCopy[state.refusal]}
					state={state.refusal}
					retryHref={`/device?user_code=${encodeURIComponent(state.userCode)}`}
				/>
			);
		default:
			return state satisfies never;
	}
}

/**
 * Lists the organization's active workspaces over the person link for a fresh review, then
 * closes that link. A recovering approval reuses its saved selection and lists nothing.
 */
function useWorkspaceChoices(state: ReviewState, mode: DeviceApprovalMode): WorkspaceChoices {
	const [choices, setChoices] = useState<WorkspaceChoices>({ kind: 'loading' });
	const organizationId = state.kind === 'review' ? state.organizationId : null;
	const personLink = mode.kind === 'interactive' ? mode.personLink : null;
	useEffect((): (() => void) => {
		if (organizationId === null || personLink === null) return (): void => {};
		let mounted = true;
		const link = createOrganizationAdminLink({ organizationId, ports: personLink });
		void listActiveOrganizationWorkspaces({ link, nextId: personLink.nextId })
			.catch((): ActiveWorkspaceListing => ({ kind: 'unavailable' }))
			.then((listing): void => {
				link.close();
				if (mounted) setChoices(listing);
			});
		return (): void => {
			mounted = false;
			link.close();
		};
	}, [organizationId, personLink]);
	return choices;
}

function ReviewDeviceApproval(props: {
	readonly state: ReviewState;
	readonly mode: DeviceApprovalMode;
}): ReactElement {
	const [selected, setSelected] = useState<readonly string[]>([]);
	const [phase, setPhase] = useState<ReviewPhase>({ kind: 'ready' });
	const pending = useRef(false);
	const { state, mode } = props;
	const choices = useWorkspaceChoices(state, mode);
	async function submit(decision: Decision): Promise<void> {
		if (mode.kind !== 'interactive' || pending.current) return;
		pending.current = true;
		setPhase({ kind: 'sending', decision });
		let outcome: DeviceDecisionOutcome;
		try {
			const response = await fetch(`/api/auth/machine-login/${decision}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					userCode: state.userCode,
					...(decision === 'approve'
						? {
								allowedWorkspaces: state.kind === 'recovering' ? state.allowedWorkspaces : selected,
							}
						: {}),
				}),
			});
			outcome = deviceDecisionOutcome(decision, response.status, await response.json());
		} catch {
			outcome = { kind: 'refused', refusal: 'unavailable' };
		}
		pending.current = false;
		if (outcome.kind === 'signed-out') {
			mode.onSessionEnded(`/device?user_code=${encodeURIComponent(state.userCode)}`);
			return;
		}
		setPhase({ kind: 'outcome', decision, outcome });
	}
	if (phase.kind === 'outcome') {
		const { decision, outcome } = phase;
		switch (outcome.kind) {
			case 'approved':
				return (
					<ApprovedDevice
						label={outcome.label}
						organization={state.organizationName}
						workspaceCount={outcome.allowedWorkspaces.length}
					/>
				);
			case 'denied':
				return <DecisionMessage state="denied" copy={deviceDeniedCopy} />;
			case 'refused':
				return (
					<DecisionMessage
						state={outcome.refusal}
						copy={deviceRefusalCopy[outcome.refusal]}
						onRetry={() => {
							void submit(decision);
						}}
					/>
				);
			case 'confirm-again': {
				const confirmPasskey = mode.kind === 'interactive' ? mode.confirmPasskey : undefined;
				return (
					<Card data-device-page-state="confirm-again">
						<CardHeader>
							<CardTitle>Confirm it's you</CardTitle>
							<CardDescription>
								{decision === 'approve' ? 'Approve' : 'Deny'} this login after confirming.
							</CardDescription>
						</CardHeader>
						<CardContent>
							<ConfirmSecondFactorStep
								labels={{
									appCodeDescription: 'Enter the code from your authenticator app.',
									confirm: 'Confirm',
									recoveryCode: 'Recovery code',
									recoveryCodeDescription: 'Enter one of your saved recovery codes.',
									useRecoveryCode: 'Use a recovery code instead',
									useAppCode: 'Use your authenticator app instead',
								}}
								onConfirmed={() => {
									void submit(decision);
								}}
								{...(confirmPasskey === undefined ? {} : { onConfirmPasskey: confirmPasskey })}
							/>
						</CardContent>
					</Card>
				);
			}
			case 'signed-out':
				return (
					<Card>
						<CardContent>Your session ended.</CardContent>
					</Card>
				);
			default:
				return outcome satisfies never;
		}
	}
	const disabled = mode.kind !== 'interactive' || phase.kind === 'sending';
	return (
		<Card data-device-page-state={state.kind} className="border-border bg-card">
			<CardHeader className="gap-2.5">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge
						variant="outline"
						className="gap-1.5 border-primary/30 bg-primary-tint text-primary-text"
					>
						<Laptop aria-hidden="true" className="size-3.5" />
						<span>Machine Login</span>
					</Badge>
					<Badge variant="outline" className="gap-1.5 font-mono">
						<Cpu aria-hidden="true" className="size-3.5 text-faint-foreground" />
						<span>{state.machineLabel}</span>
					</Badge>
				</div>
				<CardTitle>
					{state.kind === 'recovering' ? 'Approval in progress' : 'Check the code on your machine'}
				</CardTitle>
				<CardDescription>
					{state.machineLabel} · {state.organizationName}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<p className="rounded-lg border border-border bg-input py-4 text-center font-mono text-2xl font-bold tracking-widest text-foreground tabular-nums">
					{formatDeviceUserCode(state.userCode)}
				</p>
				{state.kind === 'recovering' ? (
					<p className="text-sm text-muted-foreground">
						Retry approval with the original workspace selection.
					</p>
				) : choices.kind === 'loading' ? (
					<WorkspaceChoicesPlaceholder />
				) : choices.kind === 'unavailable' ? (
					<Alert variant="destructive">
						<AlertDescription>
							Couldn't load workspaces. Reload this page to try again.
						</AlertDescription>
					</Alert>
				) : choices.workspaces.length === 0 ? (
					<div className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-input px-3.5 py-3 text-sm text-muted-foreground">
						<p>This organization has no active workspaces.</p>
						<a
							href="/organization-admin"
							className="text-xs font-medium text-primary-text hover:underline"
						>
							Create a workspace in Organizations &amp; Workspaces →
						</a>
					</div>
				) : (
					<fieldset disabled={disabled} className="flex flex-col gap-2">
						<legend className="mb-2 text-xs font-medium text-muted-foreground">
							Workspaces this machine can use
						</legend>
						{choices.workspaces.map((workspace) => (
							<Field
								key={workspace.workspaceId}
								orientation="horizontal"
								className="rounded-md border border-border-subtle bg-input px-3.5 py-2.5 transition-colors hover:border-border"
							>
								<Checkbox
									id={`workspace-${workspace.workspaceId}`}
									disabled={disabled}
									checked={selected.includes(workspace.workspaceId)}
									onCheckedChange={(checked) =>
										setSelected(
											checked
												? [...selected, workspace.workspaceId]
												: selected.filter((id) => id !== workspace.workspaceId),
										)
									}
								/>
								{/* The label names the workspace alone; its description sits beside it. */}
								<div className="flex min-w-0 flex-col gap-0.5">
									<FieldLabel htmlFor={`workspace-${workspace.workspaceId}`}>
										{workspace.name}
									</FieldLabel>
									{workspace.description.trim().length > 0 && (
										<FieldDescription className="break-words">
											{workspace.description}
										</FieldDescription>
									)}
								</div>
							</Field>
						))}
					</fieldset>
				)}
			</CardContent>
			<CardFooter className="justify-end gap-2">
				{state.kind === 'review' && (
					<Button
						id="device-deny"
						variant="outline"
						disabled={disabled}
						onClick={() => {
							void submit('deny');
						}}
					>
						Deny
					</Button>
				)}
				<Button
					id="device-approve"
					disabled={disabled || (state.kind === 'review' && choices.kind !== 'listed')}
					onClick={() => {
						void submit('approve');
					}}
				>
					{state.kind === 'recovering' ? 'Retry approval' : 'Approve'}
				</Button>
			</CardFooter>
		</Card>
	);
}

/** The workspace list's own shape, held while the person link lists the workspaces. */
function WorkspaceChoicesPlaceholder(): ReactElement {
	return (
		<div aria-busy="true" className="flex flex-col gap-2">
			<p className="mb-2 text-xs font-medium text-muted-foreground">
				Workspaces this machine can use
			</p>
			<span className="sr-only">Loading workspaces…</span>
			{[0, 1].map((row) => (
				<div
					key={row}
					aria-hidden="true"
					className="flex items-center gap-2 rounded-md border border-border-subtle bg-input px-3.5 py-2.5"
				>
					<Skeleton className="size-4 rounded-sm" />
					<Skeleton className="h-4 w-1/3" />
				</div>
			))}
		</div>
	);
}

function ApprovedDevice(props: {
	readonly label: string;
	readonly organization: string;
	readonly workspaceCount?: number;
}): ReactElement {
	return (
		<Card data-device-page-state="approved">
			<CardHeader>
				<CardTitle>Machine approved</CardTitle>
				<CardDescription>
					{props.label} · {props.organization}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<p>The machine can now finish logging in.</p>
				{props.workspaceCount !== undefined && <p>Workspaces approved: {props.workspaceCount}</p>}
			</CardContent>
			<CardFooter>
				<Button variant="outline" nativeButton={false} render={<a href="/me" />}>
					Back to your account
				</Button>
			</CardFooter>
		</Card>
	);
}

function DecisionMessage(props: {
	readonly state: string;
	readonly copy: DeviceOutcomeCopy;
	readonly retryHref?: string;
	readonly onRetry?: () => void;
}): ReactElement {
	const { action } = props.copy;
	return (
		<Card data-device-page-state={props.state}>
			<CardContent>
				<Alert variant={props.state === 'denied' ? 'default' : 'destructive'}>
					<AlertTitle>{props.copy.title}</AlertTitle>
					<AlertDescription>{props.copy.message}</AlertDescription>
				</Alert>
			</CardContent>
			<CardFooter>
				{action.kind === 'retry' && props.onRetry !== undefined ? (
					<Button type="button" onClick={props.onRetry}>
						{action.label}
					</Button>
				) : (
					<Button
						nativeButton={false}
						render={
							<a href={action.kind === 'link' ? action.href : (props.retryHref ?? '/device')} />
						}
					>
						{action.label}
					</Button>
				)}
			</CardFooter>
		</Card>
	);
}
