import { Button, IconTooltip, Skeleton } from '@agent-collaboration/switchboard-ui';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/deferred-dropdown-menu';
import { EntityChip } from '@agent-collaboration/switchboard-ui/ui/entity-chip';
import { StatusBadge } from '@agent-collaboration/switchboard-ui/ui/status-badge';
import { cn } from 'cn';
import {
	ArrowRightIcon,
	ChevronDownIcon,
	CircleHelpIcon,
	ClockIcon,
	CpuIcon,
	LayersIcon,
	MessageSquareIcon,
	RotateCcwIcon,
	ShieldAlertIcon,
	SquareTerminalIcon,
	TerminalIcon,
	XIcon,
	type LucideIcon,
} from 'lucide-react';
import { Fragment, type ReactNode, type ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import { formatDisplayIdentifier } from './approval-identifier';
import type { M2ApprovalsStatusFilter } from './approval-inbox-filters';
import {
	approvalCountLabel,
	countApprovalTypes,
	type ApprovalMachineOption,
	type ApprovalTypeFilter,
	type ApprovalWorkbenchItem,
	type ApprovalsQueueFilters,
} from './approvals-workbench-model';
import { OnlyYouBadge, PortalBadge } from './portal-badge';
import { toolKindPresentation } from './tool-kind-presentation';

/** A tool request shows the icon of what its tool does instead. */
const kindIcons: Record<
	Exclude<ApprovalWorkbenchItem['kind'], 'providerToolRequest' | 'portalToolApproval'>,
	LucideIcon
> = {
	sessionAction: TerminalIcon,
	sessionJoin: SquareTerminalIcon,
	providerApproval: TerminalIcon,
	providerQuestion: MessageSquareIcon,
	unknownApproval: CircleHelpIcon,
	machineLogin: CpuIcon,
	external: TerminalIcon,
};

export function ApprovalKindPill({ item }: { readonly item: ApprovalWorkbenchItem }): ReactElement {
	if (item.kind === 'portalToolApproval') return <PortalBadge />;
	const fullAccess =
		item.kind === 'sessionAction' && item.request.subject.kind === 'sessionFullAccess';
	const Icon = fullAccess
		? ShieldAlertIcon
		: item.kind === 'providerToolRequest'
			? toolKindPresentation[item.request.offer.kind].Icon
			: kindIcons[item.kind];
	const content = (
		<>
			<Icon className="size-3 shrink-0" aria-hidden="true" />
			<span className="truncate" title={item.label}>
				{item.label}
			</span>
		</>
	);
	return (
		<span className="min-w-0">
			{fullAccess ? (
				<StatusBadge tone="warning">{content}</StatusBadge>
			) : (
				<EntityChip kind="neutral">{content}</EntityChip>
			)}
		</span>
	);
}

export function ApprovalWorkspaces({
	item,
	onSelect,
}: {
	readonly item: ApprovalWorkbenchItem;
	readonly onSelect?: (workspaceId: string) => void;
}): ReactElement {
	return (
		<span className="inline-flex min-w-0 max-w-full items-center gap-1">
			{item.workspaces.map(({ id, name }): ReactElement => {
				const badge = (
					<EntityChip kind="workspace" mono title={name}>
						<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
						<span className="truncate">{name}</span>
					</EntityChip>
				);
				return onSelect === undefined ? (
					<span key={id} className="min-w-0">
						{badge}
					</span>
				) : (
					<button
						key={id}
						type="button"
						className="min-w-0 cursor-pointer rounded-full outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
						aria-label={`Filter by workspace: ${name}`}
						onClick={(): void => onSelect(id)}
					>
						{badge}
					</button>
				);
			})}
		</span>
	);
}

const STATUS_FILTERS = [
	{ value: 'waiting', label: 'Waiting' },
	{ value: 'terminal', label: 'Decided' },
	{ value: 'all', label: 'All' },
] as const satisfies readonly { value: M2ApprovalsStatusFilter; label: string }[];

const TYPE_FILTERS = [
	{ value: 'all-types', label: 'All' },
	{ value: 'portal', label: 'Portal' },
	{ value: 'agent', label: 'Agent' },
	{ value: 'sessions', label: 'Sessions' },
	{ value: 'machines', label: 'Machines' },
] as const satisfies readonly { value: ApprovalTypeFilter; label: string }[];

interface FilterOption {
	readonly value: string;
	readonly label: string;
	readonly count?: string | undefined;
}

/**
 * One filter chip and its menu. With `anyLabel` it can be cleared, from the menu or its own ×;
 * without, one option always applies and the chip shows it as its resting text.
 */
function QueueFilter(props: {
	readonly label: string;
	readonly icon: ReactNode;
	readonly anyLabel?: string;
	readonly options: readonly FilterOption[];
	readonly value: string;
	readonly onSelect: (value: string) => void;
}): ReactElement {
	const { label, value, options, anyLabel, onSelect } = props;
	const clearable = anyLabel !== undefined;
	const chosen =
		options.find((option) => option.value === value) ??
		(value === '' ? undefined : { value, label: formatDisplayIdentifier(value), count: undefined });
	const narrowed = clearable && chosen !== undefined;
	return (
		<div
			data-filter={label}
			className={cn(
				'inline-flex h-phone-control min-w-0 items-center rounded-md border text-xs font-medium',
				narrowed
					? 'border-wb-border-selected bg-primary-tint text-primary-text'
					: 'border-border-strong text-muted-foreground hover:bg-wb-hover',
				clearable ? '' : 'shrink-0 text-foreground',
			)}
		>
			<DropdownMenu>
				<DropdownMenuTrigger
					variant="filter-chip"
					phoneHitbox
					aria-label={chosen === undefined ? label : `${label}: ${optionText(chosen)}`}
				>
					{props.icon}
					<span className="truncate">{chosen === undefined ? label : chosen.label}</span>
					{clearable || chosen?.count === undefined ? null : (
						<>
							{' '}
							<span className="tabular-nums opacity-75">{chosen.count}</span>
						</>
					)}
					{narrowed ? null : <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
				</DropdownMenuTrigger>
				<DropdownMenuContent side="bottom" aria-label={label}>
					<DropdownMenuRadioGroup
						value={value}
						onValueChange={(next: unknown): void => {
							if (typeof next === 'string') onSelect(next);
						}}
					>
						{anyLabel === undefined ? null : (
							<DropdownMenuRadioItem value="" closeOnClick>
								{anyLabel}
							</DropdownMenuRadioItem>
						)}
						{options.map((option) => (
							<DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
								{option.count === undefined ? option.label : `${option.label} (${option.count})`}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{narrowed ? (
				<IconTooltip label={`Clear ${label} filter`}>
					<button
						type="button"
						aria-label={`Clear ${label} filter`}
						className="sb-phone-hitbox grid size-6 shrink-0 cursor-pointer place-items-center rounded-md outline-none hover:bg-primary-tint focus-visible:ring-2 focus-visible:ring-ring"
						onClick={(): void => onSelect('')}
					>
						<XIcon aria-hidden="true" className="size-3" />
					</button>
				</IconTooltip>
			) : null}
		</div>
	);
}

function optionText(option: FilterOption): string {
	return option.count === undefined ? option.label : `${option.label} ${option.count}`;
}

/** Who calls what, on one line: `Agent …94c1 → linear-prod / create_issue`. */
function PortalFlowLine(props: { readonly caller: string; readonly call: string }): ReactElement {
	return (
		<span
			data-sb-portal-flow=""
			title={`${props.caller} → ${props.call}`}
			className="flex w-full min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground"
		>
			<span className="max-w-1/2 shrink-0 truncate">{props.caller}</span>
			<ArrowRightIcon className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
			<span className="sr-only">calls</span>
			<span className="min-w-0 truncate font-mono text-foreground">{props.call}</span>
		</span>
	);
}

interface QueueMetadataPart {
	readonly text: string;
	readonly mono?: boolean;
	readonly preserve?: boolean;
}

function queueMetadataParts(item: ApprovalWorkbenchItem): readonly QueueMetadataPart[] {
	const requester = item.requester === null ? null : formatDisplayIdentifier(item.requester);
	const machine = item.machineLabel === null ? null : formatDisplayIdentifier(item.machineLabel);
	if (item.kind === 'sessionAction') {
		const parts: QueueMetadataPart[] = [];
		if (item.harness) parts.push({ text: item.harness });
		const session = item.sessionId === null ? requester : formatShortId(item.sessionId);
		if (session) {
			const isShortId = item.sessionId !== null || session.startsWith('…');
			parts.push({ text: session, mono: isShortId, preserve: isShortId });
		}
		if (machine && machine !== session) parts.push({ text: machine });
		return parts;
	}
	// The row's own line already says who calls.
	if (item.kind === 'portalToolApproval') return machine === null ? [] : [{ text: machine }];
	const parts: QueueMetadataPart[] = [];
	if (item.harness && requester?.startsWith('…')) parts.push({ text: item.harness });
	if (requester && requester !== parts.at(-1)?.text) {
		const isShortId = requester.startsWith('…');
		parts.push({ text: requester, mono: isShortId, preserve: isShortId });
	}
	if (machine && machine !== parts.at(-1)?.text) parts.push({ text: machine });
	return parts;
}

export function formatQueueExpiryLabel(expiresLabel: string): string {
	const trimmed = expiresLabel.trim();
	if (trimmed.length === 0) return '';
	if (trimmed === 'Expires in over 90 days') return '>90d left';
	const match = /^Expires in (.+)$/u.exec(trimmed);
	return match ? `${match[1]} left` : trimmed;
}

function workspaceOptions(items: readonly ApprovalWorkbenchItem[]): FilterOption[] {
	const workspaces = new Map<string, FilterOption>();
	for (const { id, name } of items.flatMap((item) => item.workspaces))
		workspaces.set(id, { value: id, label: name });
	return [...workspaces.values()];
}

interface QueueListProps {
	readonly footer?: ReactNode;
	readonly loading: boolean;
	readonly unavailable?: boolean;
	readonly waitingCountIncomplete?: boolean;
	readonly historyCountIncomplete?: boolean;
	readonly historyUnavailable?: boolean;
	readonly header?: ReactNode;
	readonly items: readonly ApprovalWorkbenchItem[];
	/** Items of the chosen status, which the type pills count. */
	readonly statusItems: readonly ApprovalWorkbenchItem[];
	readonly machines: readonly ApprovalMachineOption[];
	readonly visible: readonly ApprovalWorkbenchItem[];
	readonly selectedId: string | null;
	readonly waitingCount: number;
	readonly status: M2ApprovalsStatusFilter;
	readonly filters: ApprovalsQueueFilters;
	readonly onStatusChange: (status: M2ApprovalsStatusFilter) => void;
	readonly onFilter: (filters: ApprovalsQueueFilters) => void;
	readonly onReset: () => void;
	readonly onSelect: (id: string) => void;
}

export function ApprovalsWorkbenchQueuePane(props: QueueListProps): ReactElement {
	const {
		status,
		waitingCount,
		items,
		visible,
		filters,
		onFilter,
		loading,
		unavailable,
		historyUnavailable,
	} = props;
	const unavailableCounts = unavailable === true;
	const historyIncomplete = historyUnavailable === true || props.historyCountIncomplete === true;
	const incomplete = {
		waiting: props.waitingCountIncomplete === true,
		terminal: historyIncomplete,
		all: historyIncomplete || props.waitingCountIncomplete === true,
	} satisfies Record<M2ApprovalsStatusFilter, boolean>;
	const statusCounts = {
		waiting: waitingCount,
		terminal: items.length - waitingCount,
		all: items.length,
	} satisfies Record<M2ApprovalsStatusFilter, number>;
	const typeCounts = countApprovalTypes(props.statusItems, filters, props.machines);
	const narrowed =
		filters.type !== 'all-types' || filters.machine !== '' || filters.workspace !== '';
	return (
		<div className="flex min-h-full min-w-0 flex-1 flex-col px-3 pt-2.5 pb-3">
			{props.header}
			<div
				data-approvals-filter-bar=""
				className="mb-2.5 flex min-w-0 flex-col gap-phone-tab-stack-gap"
			>
				<div
					role="group"
					aria-label="Filter approvals"
					className="flex min-w-0 flex-wrap items-center gap-1"
				>
					<QueueFilter
						label="Status"
						icon={<ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />}
						value={status}
						options={STATUS_FILTERS.map(({ value, label }) => ({
							value,
							label,
							count: unavailableCounts
								? undefined
								: approvalCountLabel(statusCounts[value], incomplete[value]),
						}))}
						onSelect={(next): void => {
							const chosen = STATUS_FILTERS.find((option) => option.value === next);
							if (chosen !== undefined) props.onStatusChange(chosen.value);
						}}
					/>
					<QueueFilter
						label="Workspace"
						icon={<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />}
						anyLabel="Any workspace"
						value={filters.workspace}
						options={workspaceOptions(items)}
						onSelect={(workspace): void => onFilter({ ...filters, workspace })}
					/>
					<QueueFilter
						label="Machine"
						icon={<CpuIcon className="size-3.5 shrink-0" aria-hidden="true" />}
						anyLabel="Any machine"
						value={filters.machine}
						options={props.machines.map(({ value, label }) => ({
							value,
							label: formatDisplayIdentifier(label),
						}))}
						onSelect={(machine): void => onFilter({ ...filters, machine })}
					/>
				</div>
				<div
					role="group"
					aria-label="Approval type"
					className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-5 sm:gap-y-1.5"
				>
					{TYPE_FILTERS.map(({ value, label }) => {
						const count = unavailableCounts
							? undefined
							: approvalCountLabel(typeCounts[value], incomplete[status]);
						return (
							<Button
								key={value}
								type="button"
								variant="filter-pill"
								size="sm"
								shape="pill"
								phoneHitbox
								data-approval-type={value}
								aria-label={count === undefined ? label : `${label} ${count}`}
								aria-pressed={filters.type === value}
								onClick={(): void => onFilter({ ...filters, type: value })}
							>
								{label}
								{count === undefined ? null : (
									<>
										{' '}
										<span className="tabular-nums opacity-75">{count}</span>
									</>
								)}
							</Button>
						);
					})}
				</div>
			</div>
			{visible.length === 0 && !loading && !unavailable ? (
				<div
					data-sb-first-content=""
					className="flex flex-col items-center gap-1 py-5 text-sm text-muted-foreground"
				>
					{narrowed
						? 'No approvals match.'
						: status === 'terminal'
							? historyUnavailable === true
								? 'Approval history could not be loaded right now.'
								: 'No decided approvals yet.'
							: status === 'all'
								? 'No approvals yet.'
								: 'Nothing is waiting on you.'}
					{narrowed || status !== 'waiting' ? (
						<Button type="button" variant="ghost" size="sm" onClick={props.onReset}>
							<RotateCcwIcon className="size-3.5" aria-hidden="true" />
							Reset filters
						</Button>
					) : null}
				</div>
			) : null}
			{loading && visible.length === 0 ? (
				<div
					role="region"
					aria-label="Loading approvals"
					aria-busy="true"
					className="flex flex-col gap-2"
				>
					<Skeleton size="block" />
					<Skeleton size="block" />
					<Skeleton size="block" />
				</div>
			) : (
				<ul
					data-sb-first-content=""
					aria-label="Approval queue"
					className="flex min-w-0 flex-col gap-2"
				>
					{visible.map((item: ApprovalWorkbenchItem): ReactElement => {
						const selected = item.requestId === props.selectedId;
						const waiting = item.status === 'waiting';
						const urgent = item.urgent;
						const metadata = queueMetadataParts(item);
						const metadataText = metadata.map((part) => part.text).join(' · ');
						const shortExpiry = formatQueueExpiryLabel(item.expiresLabel);
						return (
							<li key={item.requestId} className="min-w-0">
								<button
									type="button"
									data-approval-row={item.requestId}
									aria-pressed={selected}
									onClick={(): void => props.onSelect(item.requestId)}
									className={cn(
										'relative flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
										selected
											? 'border-wb-border-selected bg-wb-raised'
											: urgent
												? 'border-wb-border-attention bg-wb-list hover:bg-wb-raised'
												: 'border-wb-border bg-wb-list hover:bg-wb-raised',
									)}
								>
									<span className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1">
										<span className="inline-flex min-w-0 items-center gap-1">
											<ApprovalKindPill item={item} />
											{item.kind === 'portalToolApproval' && item.request.account === 'personal' ? (
												<OnlyYouBadge />
											) : null}
										</span>
										{waiting && item.expiresLabel === '' ? null : (
											<span className="font-mono text-xs text-faint-foreground">
												{waiting ? shortExpiry : item.outcomeLabel}
											</span>
										)}
									</span>
									{item.kind === 'portalToolApproval' ? (
										<PortalFlowLine caller={item.requester ?? ''} call={item.question} />
									) : (
										<span className="line-clamp-2 min-w-0 text-sm font-semibold wrap-anywhere text-foreground">
											{item.question}
										</span>
									)}
									{metadata.length > 0 || item.workspaces.length > 0 ? (
										<span className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
											{metadata.length > 0 ? (
												<span
													title={metadataText}
													className="flex min-w-48 flex-1 items-center gap-1 overflow-hidden text-xs text-faint-foreground"
												>
													{metadata.map((part, index) => (
														<Fragment key={`${index}:${part.text}`}>
															{index > 0 ? (
																<span aria-hidden="true" className="shrink-0">
																	{' · '}
																</span>
															) : null}
															<span
																className={cn(
																	part.preserve
																		? 'shrink-0'
																		: index === metadata.length - 1
																			? 'min-w-0 truncate'
																			: 'shrink-0',
																	part.mono && 'font-mono',
																)}
															>
																{part.text}
															</span>
														</Fragment>
													))}
												</span>
											) : null}
											{item.workspaces.length > 0 ? <ApprovalWorkspaces item={item} /> : null}
										</span>
									) : null}
								</button>
							</li>
						);
					})}
				</ul>
			)}
			{loading && visible.length > 0 ? (
				<div role="region" aria-label="Loading approvals" aria-busy="true" className="mt-2">
					<Skeleton size="row" />
				</div>
			) : null}
			{props.footer}
		</div>
	);
}
