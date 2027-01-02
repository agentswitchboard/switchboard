import {
	Alert,
	AlertDescription,
	Badge,
	Button,
	Card,
	ConfirmedDestructiveButton,
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
	Input,
	Select,
	Skeleton,
	Spinner,
	StatusBadge,
	ToggleChip,
	useResponsiveDrawerDirection,
} from '@agent-collaboration/switchboard-ui';
import { useState, type ReactElement } from 'react';

import { formatShortId } from '../../admin/format-short-id';
import {
	approvalLeaseDurationPresetSchema,
	approvalLeaseTargetSchema,
	type ApprovalLeaseDurationPreset,
	type ApprovalLeaseEndedReason,
	type ApprovalLeaseRecord,
	type ApprovalLeaseTarget,
} from '../approval-schema';
import { passScope } from './approval-pass-attribution';

export interface TimedApprovalPassesDrawerProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly passes:
		| { readonly kind: 'loading' | 'not-permitted' | 'unavailable' }
		| {
				readonly kind: 'loaded';
				readonly leases: readonly ApprovalLeaseRecord[];
				readonly hasMore: boolean;
		  };
	readonly workspaces:
		| readonly { readonly workspaceId: string; readonly workspaceName: string }[]
		| 'loading'
		| 'unavailable';
	readonly sessionIds: readonly string[];
	readonly selectedDuration: ApprovalLeaseDurationPreset;
	readonly onSelectDuration: (preset: ApprovalLeaseDurationPreset) => void;
	readonly notice: {
		readonly text: string;
		readonly tone: 'positive' | 'warning' | 'destructive';
	} | null;
	readonly pending:
		| { readonly kind: 'grant' }
		| { readonly kind: 'revoke'; readonly id: string }
		| null;
	readonly onGrant: (target: ApprovalLeaseTarget) => void;
	readonly onRevoke: (id: string) => void;
	readonly onRefresh: () => void;
}
const reasonLabels = {
	hardExpiry: 'Expired',
	routerExpired: 'Expired on Router',
	revokedByPerson: 'Revoked by person',
	authorityStandingChanged: 'Revoked on authority change',
	targetSessionEnded: 'Session ended',
	routerRunRetired: 'Router restarted',
} satisfies Record<ApprovalLeaseEndedReason, string>;
const stateLabels = {
	active: 'Active',
	pendingActivation: 'Arming…',
	expired: 'Expired',
	revoked: 'Revoked',
	targetEnded: 'Target ended',
} satisfies Record<ApprovalLeaseRecord['state'], string>;

function isCurrent(lease: ApprovalLeaseRecord): boolean {
	return lease.state === 'pendingActivation' || lease.state === 'active';
}

function PassRow({
	lease,
	pending,
	onRevoke,
}: { readonly lease: ApprovalLeaseRecord } & Pick<
	TimedApprovalPassesDrawerProps,
	'pending' | 'onRevoke'
>): ReactElement {
	const { approvalGrantLeaseId: id, state, target, workspaceName, endedReason } = lease;
	const current = isCurrent(lease);
	const scope = passScope(target.kind);
	const name =
		target.kind === 'topSession'
			? workspaceName + ' · Session ' + formatShortId(target.sessionId)
			: workspaceName;
	return (
		<li>
			<Card data-sb-approval-lease-row={id}>
				<div className="flex min-w-0 flex-col gap-2 p-3">
					<div className="flex flex-wrap items-center gap-1.5">
						<StatusBadge
							tone={
								state === 'active'
									? 'positive'
									: state === 'pendingActivation'
										? 'warning'
										: 'neutral'
							}
						>
							{stateLabels[state]}
						</StatusBadge>
						<Badge variant="info">{scope}</Badge>
						<Badge variant="neutral" mono>
							{lease.durationPreset}
						</Badge>
						{current ? (
							<span className="ml-auto font-mono text-xs text-faint-foreground">
								{lease.remaining}
							</span>
						) : null}
					</div>
					<div className="flex min-w-0 items-center gap-1 text-sm font-medium" title={name}>
						<span className="min-w-0 truncate">{workspaceName}</span>
						{target.kind === 'topSession' ? (
							<span className="shrink-0" title={target.sessionId}>
								· Session {formatShortId(target.sessionId)}
							</span>
						) : null}
					</div>
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
						<span title={id}>Pass {formatShortId(id)}</span>
						{current ? (
							<ConfirmedDestructiveButton
								label="Revoke"
								armedLabel="Confirm revoke"
								size="xs"
								phoneHitbox
								dialogTitle="Revoke timed pass?"
								dialogDescription="End this pass before its scheduled expiry."
								dialogTarget={{
									label: scope + ' · ' + name,
									subtitle: 'Pass ' + formatShortId(id),
								}}
								dialogConsequences={[
									'Auto-approvals for this pass stop immediately on Central and connected Routers.',
									'Future provider tool requests will wait for your approval again.',
								]}
								dialogReversibility="Timed passes cannot be resumed once revoked; start a new pass if needed."
								dialogConfirmLabel="Revoke pass"
								pending={pending?.kind === 'revoke' && pending.id === id}
								pendingLabel="Revoking…"
								disabled={pending !== null}
								onConfirm={() => onRevoke(id)}
							/>
						) : endedReason ? (
							<span>{reasonLabels[endedReason]}</span>
						) : null}
					</div>
				</div>
			</Card>
		</li>
	);
}

function GrantPass(props: TimedApprovalPassesDrawerProps): ReactElement {
	const [scope, setScope] = useState<ApprovalLeaseTarget['kind']>('workspaceRoot');
	const [workspaceId, setWorkspaceId] = useState('');
	const [selection, setSelection] = useState('');
	const [manualId, setManualId] = useState('');
	const { workspaces, sessionIds, pending } = props;
	const manual = selection === 'other' || sessionIds.length === 0;
	const sessionId = manual ? manualId.trim() : selection;
	const validSession = manual || sessionIds.includes(selection);
	const selected =
		typeof workspaces !== 'string' && workspaces.some((row) => row.workspaceId === workspaceId);
	const target = approvalLeaseTargetSchema.safeParse(
		scope === 'workspaceRoot'
			? { kind: scope, workspaceId }
			: { kind: scope, workspaceId, sessionId },
	);
	const canGrant =
		selected &&
		target.success &&
		(scope === 'workspaceRoot' || validSession) &&
		pending === null &&
		props.passes.kind === 'loaded';
	return (
		<section
			data-sb-grant-lease-form=""
			className="flex min-w-0 flex-col gap-3 border-t border-border pt-4 text-sm"
		>
			<h3 className="font-semibold">Grant a new pass</h3>
			<div role="group" aria-label="Pass scope" className="flex flex-wrap gap-2">
				<ToggleChip
					phoneHitbox
					label="Workspace"
					checked={scope === 'workspaceRoot'}
					disabled={pending !== null}
					onToggle={() => setScope('workspaceRoot')}
				/>
				<ToggleChip
					phoneHitbox
					label="Session"
					checked={scope === 'topSession'}
					disabled={pending !== null}
					onToggle={() => setScope('topSession')}
				/>
			</div>
			{workspaces === 'loading' ? (
				<Skeleton size="row" />
			) : workspaces === 'unavailable' ? (
				<Alert variant="warning">
					<AlertDescription>Workspaces are unavailable. Refresh to try again.</AlertDescription>
				</Alert>
			) : workspaces.length === 0 ? (
				<p>No active workspaces available.</p>
			) : (
				<label className="flex min-w-0 flex-col gap-1">
					Workspace
					<Select
						value={selected ? workspaceId : ''}
						disabled={pending !== null}
						onChange={(event) => {
							setWorkspaceId(event.currentTarget.value);
							setSelection('');
							setManualId('');
						}}
					>
						<option value="">Choose a workspace</option>
						{workspaces.map((row) => (
							<option key={row.workspaceId} value={row.workspaceId}>
								{row.workspaceName}
							</option>
						))}
					</Select>
				</label>
			)}
			{scope === 'topSession' ? (
				<>
					{sessionIds.length > 0 ? (
						<label className="flex flex-col gap-1">
							Top-level session
							<Select
								value={validSession ? selection : ''}
								disabled={pending !== null}
								onChange={(event) => setSelection(event.currentTarget.value)}
							>
								<option value="">Choose a recent session</option>
								{sessionIds.map((id) => (
									<option key={id} value={id} title={id}>
										Session {formatShortId(id)}
									</option>
								))}
								<option value="other">Other session ID…</option>
							</Select>
						</label>
					) : null}
					{manual ? (
						<label className="flex flex-col gap-1">
							Top-level session ID
							<Input
								placeholder="Session UUIDv7"
								value={manualId}
								disabled={pending !== null}
								onChange={(event) => setManualId(event.currentTarget.value)}
							/>
							<span className="text-xs text-muted-foreground">
								Enter a valid UUIDv7 for a top-level session in this workspace.
							</span>
						</label>
					) : null}
					<p className="text-xs text-muted-foreground">
						Includes prompts this session escalates from delegates and sub-agents.
					</p>
				</>
			) : (
				<Alert variant="warning" role="note" data-sb-workspace-scope-warning="">
					<AlertDescription>
						Covers every agent session on every Mac allowed in this workspace for the selected
						duration. Choose Session to limit auto-approval to one top-level session and its
						delegates.
					</AlertDescription>
				</Alert>
			)}
			<div role="group" aria-label="Duration" className="flex flex-wrap gap-2">
				{approvalLeaseDurationPresetSchema.options.map((preset) => (
					<ToggleChip
						key={preset}
						phoneHitbox
						label={preset}
						checked={preset === props.selectedDuration}
						onToggle={() => props.onSelectDuration(preset)}
						disabled={pending !== null}
					/>
				))}
			</div>
			<p className="text-xs text-faint-foreground">
				Non-renewable. Ended passes are automatically deleted after 7 days.
			</p>
			<Button
				type="button"
				size="sm"
				variant="positive"
				phoneHitbox
				disabled={!canGrant}
				onClick={() => {
					if (canGrant) props.onGrant(target.data);
				}}
			>
				{pending?.kind === 'grant' ? (
					<>
						<Spinner /> Starting pass…
					</>
				) : (
					'Start timed pass'
				)}
			</Button>
		</section>
	);
}

export function TimedApprovalPassesDrawer(props: TimedApprovalPassesDrawerProps): ReactElement {
	const { passes, notice } = props;
	const leases = passes.kind === 'loaded' ? passes.leases : [];
	const active = leases.filter(isCurrent);
	const ended = leases.filter((row) => !isCurrent(row));
	const rows = (items: readonly ApprovalLeaseRecord[]): ReactElement => (
		<ul className="flex min-w-0 flex-col gap-3">
			{items.map((lease) => (
				<PassRow
					key={lease.approvalGrantLeaseId}
					lease={lease}
					pending={props.pending}
					onRevoke={props.onRevoke}
				/>
			))}
		</ul>
	);
	return (
		<Drawer
			open={props.open}
			onOpenChange={props.onOpenChange}
			direction={useResponsiveDrawerDirection()}
		>
			<DrawerContent size="md">
				<DrawerHeader>
					<DrawerTitle>Timed approval passes</DrawerTitle>
					<DrawerDescription>
						Auto-approves new provider tool prompts with Allow once. Never covers Switchboard Tool
						Portal calls, agent questions, or already-waiting prompts.
					</DrawerDescription>
				</DrawerHeader>
				<DrawerBody>
					<div className="flex min-w-0 flex-col gap-4 text-sm">
						{notice ? (
							<Alert variant={notice.tone}>
								<AlertDescription>{notice.text}</AlertDescription>
							</Alert>
						) : null}
						<section className="flex min-w-0 flex-col gap-2">
							<div className="flex items-center justify-between">
								<h3 className="font-semibold">Active passes</h3>
								<Button
									type="button"
									size="xs"
									variant="outline"
									phoneHitbox
									onClick={props.onRefresh}
									disabled={passes.kind === 'loading' || props.pending !== null}
								>
									Refresh
								</Button>
							</div>
							{passes.kind === 'loading' ? (
								<div role="status" aria-busy="true" className="flex flex-col gap-2">
									<Skeleton size="row" />
									<Skeleton size="row" />
								</div>
							) : passes.kind !== 'loaded' ? (
								<Alert variant="warning">
									<AlertDescription>
										{passes.kind === 'not-permitted'
											? 'You do not have permission to view timed passes.'
											: 'Timed passes are unavailable. Refresh to try again.'}
									</AlertDescription>
								</Alert>
							) : active.length ? (
								rows(active)
							) : (
								<p className="text-muted-foreground">No active timed passes.</p>
							)}
							{passes.kind === 'loaded' && passes.hasMore ? (
								<p>Ended pass history may be incomplete. All active passes are shown above.</p>
							) : null}
						</section>
						<GrantPass {...props} />
						{ended.length ? (
							<details>
								<summary className="cursor-pointer py-3 font-semibold">
									Show ended ({ended.length})
								</summary>
								{rows(ended)}
							</details>
						) : null}
					</div>
				</DrawerBody>
			</DrawerContent>
		</Drawer>
	);
}
