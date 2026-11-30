import {
	ChevronDownIcon,
	ClockIcon,
	CpuIcon,
	FolderIcon,
	HelpCircleIcon,
	LaptopIcon,
	LayersIcon,
	ShieldAlertIcon,
	TerminalIcon,
	ZapIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Input } from '../ui/input';
import {
	formatOptionLifetime,
	type ApprovalRequestRecord,
	type OptionEffect,
} from './approval-schema';

type ProviderApprovalRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }>;
type ProviderQuestionRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }>;
type UnprovenCallRecord = Extract<ApprovalRequestRecord, { readonly kind: 'unprovenCall' }>;

export interface ProviderApprovalCardProps {
	readonly request: ProviderApprovalRecord;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
}

export function ProviderApprovalCard(props: ProviderApprovalCardProps): ReactElement {
	const { request } = props;
	const statusVariant =
		request.status === 'waiting'
			? 'warning'
			: request.status === 'decided'
				? 'positive'
				: 'destructive';
	const statusText =
		request.status === 'waiting'
			? 'Tool Approval'
			: request.status === 'decided'
				? 'Allowed'
				: request.status === 'aborted'
					? 'Aborted'
					: 'Declined';

	const allowOptions = request.offer.options.filter((option) => option.effect === 'allow');
	const primaryAllow =
		allowOptions.find((option) => option.lasts.kind === 'thisRequest') ?? allowOptions[0];
	const timedAllow = allowOptions.find(
		(option) => option.id !== primaryAllow?.id && option.lasts.kind === 'forDuration',
	);
	const extraAllows = allowOptions.filter(
		(option) => option.id !== primaryAllow?.id && option.id !== timedAllow?.id,
	);
	const declineOption = request.offer.options.find((option) => option.effect === 'decline');
	const abortOption = request.offer.options.find((option) => option.effect === 'abort');

	return (
		<Card className="gap-3.5 border-border p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant={statusVariant}>
						<ShieldAlertIcon className="size-3.5" />
						<span>{statusText}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<LayersIcon className="size-3.5 text-faint-foreground" />
						<span>{request.workspace}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<CpuIcon className="size-3.5 text-faint-foreground" />
						<span>{request.machineId}</span>
					</Badge>
				</div>
				<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
			</div>

			<div className="flex flex-col gap-1.5">
				<div className="text-base font-semibold tracking-tight text-foreground">
					{request.offer.title}
				</div>
				{request.offer.description !== undefined ? (
					<p className="text-sm text-muted-foreground">{request.offer.description}</p>
				) : null}
			</div>

			{request.offer.subject !== undefined ? (
				<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
					<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
						<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
							<TerminalIcon className="size-3.5" />
							<span>Command</span>
						</span>
						<span className="min-w-0 truncate text-right font-mono text-foreground">
							{request.offer.subject}
						</span>
					</div>
				</div>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
				<div className="flex items-center gap-2">
					{abortOption !== undefined ? (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="text-destructive hover:bg-destructive-tint hover:text-destructive"
							disabled={request.status !== 'waiting'}
							onClick={(): void => {
								props.onSelectOption(request.requestId, abortOption.id, abortOption.effect);
							}}
						>
							{request.chosenOptionId === abortOption.id
								? `✓ ${abortOption.label}`
								: abortOption.label}
						</Button>
					) : null}
				</div>

				<div className="flex flex-wrap items-center justify-end gap-2">
					{declineOption !== undefined ? (
						<Button
							type="button"
							size="sm"
							variant="destructive"
							disabled={request.status !== 'waiting'}
							onClick={(): void => {
								props.onSelectOption(request.requestId, declineOption.id, declineOption.effect);
							}}
						>
							{request.chosenOptionId === declineOption.id
								? `✓ ${declineOption.label}`
								: declineOption.label}
						</Button>
					) : null}

					{timedAllow !== undefined ? (
						<Button
							type="button"
							size="sm"
							variant="secondary"
							disabled={request.status !== 'waiting'}
							onClick={(): void => {
								props.onSelectOption(request.requestId, timedAllow.id, timedAllow.effect);
							}}
						>
							<ClockIcon className="size-3.5 text-muted-foreground" />
							<span>
								{request.chosenOptionId === timedAllow.id
									? `✓ ${timedAllow.label}`
									: timedAllow.label}
							</span>
						</Button>
					) : null}

					{primaryAllow !== undefined ? (
						<div className="inline-flex h-8 items-stretch divide-x divide-positive-border overflow-hidden rounded-md border border-positive-border bg-positive-tint">
							<button
								type="button"
								disabled={request.status !== 'waiting'}
								onClick={(): void => {
									props.onSelectOption(request.requestId, primaryAllow.id, primaryAllow.effect);
								}}
								className="inline-flex cursor-pointer items-center px-3 text-xs font-semibold text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
							>
								{request.chosenOptionId === primaryAllow.id
									? `✓ ${primaryAllow.label}`
									: primaryAllow.label}
							</button>
							{extraAllows.length > 0 ? (
								<DropdownMenu>
									<DropdownMenuTrigger
										disabled={request.status !== 'waiting'}
										aria-label="More allow scopes"
										className="inline-flex cursor-pointer items-center justify-center px-2 text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
									>
										<ChevronDownIcon className="size-3.5" />
									</DropdownMenuTrigger>
									<DropdownMenuContent side="bottom" align="end" className="min-w-60">
										{extraAllows.map((option) => {
											const lifetime = formatOptionLifetime(option.lasts);
											return (
												<DropdownMenuItem
													key={option.id}
													className="flex flex-col items-start gap-0.5 py-2"
													onClick={(): void => {
														props.onSelectOption(request.requestId, option.id, option.effect);
													}}
												>
													<div className="flex w-full items-center justify-between gap-2">
														<span className="font-medium text-foreground">{option.label}</span>
														{lifetime.persistent ? (
															<Badge variant="accent">Persistent</Badge>
														) : lifetime.unverified ? (
															<Badge variant="warning">Not verified</Badge>
														) : null}
													</div>
													<span className="text-xs text-faint-foreground">{lifetime.text}</span>
												</DropdownMenuItem>
											);
										})}
									</DropdownMenuContent>
								</DropdownMenu>
							) : null}
						</div>
					) : null}
				</div>
			</div>
		</Card>
	);
}

export interface UnprovenCallCardProps {
	readonly request: UnprovenCallRecord;
	readonly onDecide: (requestId: string, decision: 'allow' | 'decline') => void;
}

export function UnprovenCallCard(props: UnprovenCallCardProps): ReactElement {
	const { request } = props;
	const op = request.offer.operation;
	const statusVariant =
		request.status === 'waiting'
			? 'warning'
			: request.status === 'decided'
				? 'positive'
				: 'destructive';

	return (
		<Card className="gap-4 border-border p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant={statusVariant}>
						<ZapIcon className="size-3.5" />
						<span>
							{request.status === 'waiting'
								? 'Unproven Call'
								: request.decision === 'allow'
									? 'Allowed'
									: 'Declined'}
						</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<LayersIcon className="size-3.5 text-faint-foreground" />
						<span>{request.workspace}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<CpuIcon className="size-3.5 text-faint-foreground" />
						<span>{request.machineId}</span>
					</Badge>
				</div>
				<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
			</div>

			<div className="flex flex-col gap-1.5">
				<div className="text-base font-semibold tracking-tight text-foreground">
					{op.kind === 'startSession' ? `Start ${op.agentProgram} session` : 'End session'}
				</div>
				<p className="text-sm text-muted-foreground">
					Held on your Mac until you allow or decline this request.
				</p>
			</div>

			{op.kind === 'startSession' ? (
				<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
					<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
						<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
							<FolderIcon className="size-3.5" />
							<span>Folder</span>
						</span>
						<span className="min-w-0 truncate text-right font-mono text-foreground">
							{op.workingFolder}
						</span>
					</div>
					<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
						<span className="shrink-0 text-faint-foreground">Mode</span>
						<span className="font-mono text-foreground">{op.mode}</span>
					</div>
				</div>
			) : null}

			<div className="flex items-center justify-between gap-2">
				<span className="text-xs text-faint-foreground">This request only</span>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="destructive"
						disabled={request.status !== 'waiting'}
						onClick={(): void => {
							props.onDecide(request.requestId, 'decline');
						}}
					>
						Decline
					</Button>
					<Button
						type="button"
						size="sm"
						variant="positive"
						disabled={request.status !== 'waiting'}
						onClick={(): void => {
							props.onDecide(request.requestId, 'allow');
						}}
					>
						Allow
					</Button>
				</div>
			</div>
		</Card>
	);
}

export interface ProviderQuestionCardProps {
	readonly request: ProviderQuestionRecord;
	readonly onSubmit: (requestId: string, values: Readonly<Record<number, string>>) => void;
	readonly onDecline: (requestId: string) => void;
}

export function ProviderQuestionCard(props: ProviderQuestionCardProps): ReactElement {
	const { request } = props;
	const [answers, setAnswers] = useState<Readonly<Record<number, string>>>({});
	const statusVariant =
		request.status === 'waiting'
			? 'accent'
			: request.status === 'decided'
				? 'positive'
				: 'destructive';

	return (
		<Card className="gap-4 border-border p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge variant={statusVariant}>
						<HelpCircleIcon className="size-3.5" />
						<span>{request.status === 'waiting' ? 'Question' : request.status}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<LayersIcon className="size-3.5 text-faint-foreground" />
						<span>{request.workspace}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<CpuIcon className="size-3.5 text-faint-foreground" />
						<span>{request.machineId}</span>
					</Badge>
				</div>
				<span className="font-mono text-xs text-faint-foreground">{request.expiresLabel}</span>
			</div>

			<p className="text-sm font-medium text-foreground">{request.offer.prompt}</p>

			<div className="flex flex-col gap-3">
				{request.offer.fields.map((field) => (
					<div key={field.fieldId} className="flex flex-col gap-1.5">
						<label className="text-xs font-medium text-muted-foreground">{field.label}</label>
						{field.kind === 'singleChoice' ? (
							<div className="flex flex-wrap gap-2">
								{field.options.map((opt) => (
									<Button
										key={opt.optionId}
										type="button"
										size="sm"
										variant={
											answers[field.fieldId] === String(opt.optionId) ? 'default' : 'secondary'
										}
										disabled={request.status !== 'waiting'}
										onClick={(): void => {
											setAnswers((prev) => ({ ...prev, [field.fieldId]: String(opt.optionId) }));
										}}
									>
										{opt.label}
									</Button>
								))}
							</div>
						) : (
							<Input
								value={answers[field.fieldId] ?? ''}
								disabled={request.status !== 'waiting'}
								placeholder={field.description ?? 'Enter answer…'}
								onChange={(event): void => {
									const nextVal = event.target.value;
									setAnswers((prev) => ({ ...prev, [field.fieldId]: nextVal }));
								}}
							/>
						)}
					</div>
				))}
			</div>

			<div className="flex items-center justify-between gap-2">
				<span className="font-mono text-xs text-faint-foreground">{request.requestId}</span>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="destructive"
						disabled={request.status !== 'waiting'}
						onClick={(): void => {
							props.onDecline(request.requestId);
						}}
					>
						Decline
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={request.status !== 'waiting'}
						onClick={(): void => {
							props.onSubmit(request.requestId, answers);
						}}
					>
						Submit answer
					</Button>
				</div>
			</div>
		</Card>
	);
}

export interface MachineLoginWorkspaceChoice {
	readonly id: string;
	readonly name: string;
	readonly description: string;
}

export interface MachineLoginApprovalCardProps {
	readonly userCode: string;
	readonly machineLabel: string;
	readonly status: 'waiting' | 'approved' | 'denied';
	readonly workspaces: readonly MachineLoginWorkspaceChoice[];
	readonly selectedWorkspaceId: string;
	readonly factorNote: string;
	readonly onSelectWorkspace: (workspaceId: string) => void;
	readonly onApprove: () => void;
	readonly onDeny: () => void;
}

export function MachineLoginApprovalCard(props: MachineLoginApprovalCardProps): ReactElement {
	return (
		<Card className="gap-4 border-border p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					<Badge
						variant={
							props.status === 'waiting'
								? 'accent'
								: props.status === 'approved'
									? 'positive'
									: 'destructive'
						}
					>
						<LaptopIcon className="size-3.5" />
						<span>{props.status === 'waiting' ? 'Machine Login' : props.status}</span>
					</Badge>
					<Badge variant="neutral" className="font-mono">
						<CpuIcon className="size-3.5 text-faint-foreground" />
						<span>{props.machineLabel}</span>
					</Badge>
				</div>
				<span className="text-xs text-faint-foreground">Verify code matches terminal</span>
			</div>

			<div className="rounded-lg border border-border bg-input py-4 text-center font-mono text-2xl font-bold tracking-widest text-foreground tabular-nums">
				{props.userCode}
			</div>

			<div className="flex flex-col gap-2">
				<span className="text-xs font-medium text-muted-foreground">Workspace</span>
				{props.workspaces.map((ws) => (
					<label
						key={ws.id}
						className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 hover:border-border"
					>
						<div>
							<div className="text-sm font-medium text-foreground">{ws.name}</div>
							<div className="text-xs text-faint-foreground">{ws.description}</div>
						</div>
						<input
							type="radio"
							name="device-workspace"
							checked={props.selectedWorkspaceId === ws.id}
							disabled={props.status !== 'waiting'}
							onChange={(): void => {
								props.onSelectWorkspace(ws.id);
							}}
						/>
					</label>
				))}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
				<span className="text-xs text-faint-foreground">{props.factorNote}</span>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="destructive"
						disabled={props.status !== 'waiting'}
						onClick={props.onDeny}
					>
						Deny
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={props.status !== 'waiting'}
						onClick={props.onApprove}
					>
						Approve login
					</Button>
				</div>
			</div>
		</Card>
	);
}
