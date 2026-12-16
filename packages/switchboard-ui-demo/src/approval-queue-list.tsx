import type { M2ApprovalsStatusFilter } from '@agent-collaboration/switchboard-auth-ui/approvals';
import {
	Badge,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
	IconTooltip,
	Tabs,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui';
import { cn } from 'cn';
import {
	ChevronDownIcon,
	CpuIcon,
	LayersIcon,
	MessageSquareIcon,
	SearchIcon,
	ShieldAlertIcon,
	SquareTerminalIcon,
	TerminalIcon,
	XIcon,
	type LucideIcon,
} from 'lucide-react';
import { type ChangeEvent, type ReactElement } from 'react';

import { emptyQueueFilters, type ApprovalQueueItem, type QueueFilters } from './approval-queue';

const kindIcons: Record<ApprovalQueueItem['kind'], LucideIcon> = {
	sessionAction: TerminalIcon,
	sessionJoin: SquareTerminalIcon,
	providerApproval: TerminalIcon,
	providerQuestion: MessageSquareIcon,
	machineLogin: CpuIcon,
};

export function ApprovalKindPill({ item }: { readonly item: ApprovalQueueItem }): ReactElement {
	const fullAccess =
		item.kind === 'sessionAction' && item.request.subject.kind === 'sessionFullAccess';
	const Icon = fullAccess ? ShieldAlertIcon : kindIcons[item.kind];
	return (
		<span className="min-w-0">
			<Badge variant={fullAccess ? 'warning' : 'neutral'}>
				<Icon className="size-3 shrink-0" aria-hidden="true" />
				<span className="truncate" title={item.label}>
					{item.label}
				</span>
			</Badge>
		</span>
	);
}

export function ApprovalWorkspaces({
	item,
	onSelect,
}: {
	readonly item: ApprovalQueueItem;
	readonly onSelect?: (workspaceId: string) => void;
}): ReactElement {
	if (item.workspaces.length === 0) {
		return <span className="text-xs text-muted-foreground">No workspace</span>;
	}
	return (
		<span className="inline-flex min-w-0 max-w-full items-center gap-1">
			{item.workspaces.map(({ id, name }): ReactElement => {
				const badge = (
					<Badge variant="info" mono title={name}>
						<LayersIcon className="size-3 shrink-0" aria-hidden="true" />
						<span className="truncate">{name}</span>
					</Badge>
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

interface FilterOption {
	readonly value: string;
	readonly label: string;
	readonly count?: number;
}

function QueueFilter(props: {
	readonly label: string;
	readonly options: readonly FilterOption[];
	readonly value: string;
	readonly onSelect: (value: string) => void;
}): ReactElement {
	const { label, value, options, onSelect } = props;
	const active = options.find((option: FilterOption): boolean => option.value === value);
	return (
		<div
			className={cn(
				'inline-flex h-topbar-chip min-w-0 max-w-full items-center rounded-md border text-xs',
				active
					? 'border-wb-border-selected bg-primary-tint text-primary-text'
					: 'border-border-strong text-muted-foreground hover:bg-wb-hover',
			)}
		>
			<DropdownMenu>
				<DropdownMenuTrigger variant="filter-chip">
					<span className="truncate">{active ? `${label}: ${active.label}` : label}</span>
					{active ? null : <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
				</DropdownMenuTrigger>
				<DropdownMenuContent side="bottom" aria-label={label}>
					<DropdownMenuRadioGroup
						value={value}
						onValueChange={(next: unknown): void => {
							if (typeof next === 'string') onSelect(next);
						}}
					>
						<DropdownMenuRadioItem value="" closeOnClick>
							Any {label.toLowerCase()}
						</DropdownMenuRadioItem>
						{options.map((option: FilterOption): ReactElement => (
							<DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
								{option.label}
								{option.count === undefined ? null : ` (${String(option.count)})`}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			{active ? (
				<IconTooltip label={`Clear ${label} filter`}>
					<button
						type="button"
						aria-label={`Clear ${label} filter`}
						className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md outline-none hover:bg-primary-tint focus-visible:ring-2 focus-visible:ring-ring"
						onClick={(): void => onSelect('')}
					>
						<XIcon aria-hidden="true" className="size-3" />
					</button>
				</IconTooltip>
			) : null}
		</div>
	);
}

function uniqueOptions(labels: readonly string[]): FilterOption[] {
	return [...new Set(labels)].map((label: string): FilterOption => ({ value: label, label }));
}

function machineOptions(items: readonly ApprovalQueueItem[]): FilterOption[] {
	const machines = new Map<string, FilterOption>();
	for (const item of items) {
		const value = item.machineId ?? item.machineLabel;
		machines.set(value, { value, label: item.machineLabel });
	}
	return [...machines.values()];
}

function workspaceOptions(items: readonly ApprovalQueueItem[]): FilterOption[] {
	const workspaces = new Map<string, FilterOption>();
	for (const item of items) {
		for (const workspace of item.workspaces) {
			workspaces.set(workspace.id, {
				value: workspace.id,
				label: workspace.name,
				count: (workspaces.get(workspace.id)?.count ?? 0) + 1,
			});
		}
	}
	return [...workspaces.values()];
}

interface QueueListProps {
	readonly items: readonly ApprovalQueueItem[];
	readonly visible: readonly ApprovalQueueItem[];
	readonly selectedId: string | null;
	readonly waitingCount: number;
	readonly status: M2ApprovalsStatusFilter;
	readonly filters: QueueFilters;
	readonly onStatusChange: (status: M2ApprovalsStatusFilter) => void;
	readonly onFilter: (filters: QueueFilters) => void;
	readonly onSelect: (id: string) => void;
}

export function ApprovalQueueList(props: QueueListProps): ReactElement {
	const { status, waitingCount, items, visible, filters, onFilter } = props;
	const machines = machineOptions(items);
	const hasActiveFilter =
		filters.query.trim().length > 0 ||
		filters.kind.length > 0 ||
		filters.machine.length > 0 ||
		filters.workspace.length > 0;
	return (
		<div className="flex min-w-0 flex-col p-3">
			<Tabs
				value={status}
				onValueChange={(value: unknown): void => {
					if (value === 'waiting' || value === 'terminal' || value === 'all')
						props.onStatusChange(value);
				}}
			>
				<TabsList aria-label="Filter by status" layout="workbench">
					<TabsTrigger size="sm" value="waiting">
						Waiting {waitingCount}
					</TabsTrigger>
					<TabsTrigger size="sm" value="terminal">
						Decided {items.length - waitingCount}
					</TabsTrigger>
					<TabsTrigger size="sm" value="all">
						All {items.length}
					</TabsTrigger>
				</TabsList>
			</Tabs>
			<label className="my-2 flex h-trigger min-w-0 items-center gap-2 rounded-md border border-wb-border bg-wb-input px-2.5 text-faint-foreground focus-within:border-primary">
				<SearchIcon className="size-4 shrink-0" aria-hidden="true" />
				<input
					type="search"
					value={filters.query}
					placeholder="Search session or machine…"
					aria-label="Search approvals"
					className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-faint-foreground"
					onChange={(event: ChangeEvent<HTMLInputElement>): void =>
						onFilter({ ...filters, query: event.target.value })
					}
				/>
			</label>
			<div className="mb-3 flex min-w-0 flex-wrap gap-1.5">
				<QueueFilter
					label="Kind"
					value={filters.kind}
					options={uniqueOptions(items.map((item: ApprovalQueueItem): string => item.label))}
					onSelect={(kind: string): void => onFilter({ ...filters, kind })}
				/>
				<QueueFilter
					label="Machine"
					value={
						machines.find((option: FilterOption): boolean => option.label === filters.machine)
							?.value ?? filters.machine
					}
					options={machines}
					onSelect={(machine: string): void => onFilter({ ...filters, machine })}
				/>
				<QueueFilter
					label="Workspace"
					value={filters.workspace}
					options={workspaceOptions(items)}
					onSelect={(workspace: string): void => onFilter({ ...filters, workspace })}
				/>
			</div>
			{visible.length === 0 ? (
				<div className="flex flex-col items-center gap-1 py-5 text-sm text-muted-foreground">
					{hasActiveFilter ? (
						<>
							No approvals match.
							<button
								type="button"
								className="cursor-pointer text-primary-text hover:underline"
								onClick={(): void => onFilter(emptyQueueFilters)}
							>
								Clear search and filters
							</button>
						</>
					) : status === 'terminal' ? (
						'No decided approvals yet.'
					) : status === 'all' ? (
						'No approvals yet.'
					) : (
						'Nothing is waiting on you.'
					)}
				</div>
			) : null}
			<ul aria-label="Approval queue" className="flex min-w-0 flex-col gap-2">
				{visible.map((item: ApprovalQueueItem): ReactElement => {
					const selected = item.requestId === props.selectedId;
					const waiting = item.status === 'waiting';
					const urgent = waiting && item.expiresMin !== null && item.expiresMin <= 8;
					const shortExpiry = item.expiresMin === null ? '—' : `${String(item.expiresMin)}m`;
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
								{selected ? (
									<span
										aria-hidden="true"
										className="absolute top-2.5 bottom-2.5 -left-px w-selection-bar rounded-full bg-primary"
									/>
								) : null}
								<span className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1">
									<ApprovalKindPill item={item} />
									{waiting && item.expiresLabel === '' ? null : (
										<span className="font-mono text-xs text-faint-foreground">
											{waiting ? shortExpiry : item.outcomeLabel}
										</span>
									)}
								</span>
								<span className="line-clamp-2 min-w-0 text-sm font-semibold wrap-anywhere text-foreground">
									{item.question}
								</span>
								<span className="flex w-full min-w-0 items-center justify-between gap-2">
									<span className="min-w-0 flex-1 truncate text-xs text-faint-foreground">
										{item.requester} · {item.machineLabel}
									</span>
									<ApprovalWorkspaces item={item} />
								</span>
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
