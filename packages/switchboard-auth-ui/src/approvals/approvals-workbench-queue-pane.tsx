import {
	Badge,
	Button,
	IconTooltip,
	SearchInput,
	Skeleton,
	Tabs,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/deferred-dropdown-menu';
import { cn } from 'cn';
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	ClockIcon,
	CpuIcon,
	LayersIcon,
	ListIcon,
	MessageSquareIcon,
	ShieldAlertIcon,
	SlidersHorizontalIcon,
	SquareTerminalIcon,
	TerminalIcon,
	XIcon,
	type LucideIcon,
} from 'lucide-react';
import { Fragment, useId, useState, type ReactNode, type ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import { formatDisplayIdentifier } from './approval-identifier';
import type { M2ApprovalsStatusFilter } from './approval-inbox-filters';
import {
	emptyApprovalsQueueFilters,
	type ApprovalWorkbenchItem,
	type ApprovalsQueueFilters,
} from './approvals-workbench-model';

const kindIcons: Record<ApprovalWorkbenchItem['kind'], LucideIcon> = {
	sessionAction: TerminalIcon,
	sessionJoin: SquareTerminalIcon,
	providerApproval: TerminalIcon,
	providerQuestion: MessageSquareIcon,
	machineLogin: CpuIcon,
	external: TerminalIcon,
};

export function ApprovalKindPill({ item }: { readonly item: ApprovalWorkbenchItem }): ReactElement {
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
	readonly item: ApprovalWorkbenchItem;
	readonly onSelect?: (workspaceId: string) => void;
}): ReactElement {
	return (
		<span className="inline-flex min-w-0 max-w-full items-center gap-1">
			{item.workspaces.map(({ id, name }): ReactElement => {
				const badge = (
					<Badge variant="info" mono title={name}>
						<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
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
			data-filter={label}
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

function machineOptions(items: readonly ApprovalWorkbenchItem[]): FilterOption[] {
	const machines = new Map<string, FilterOption>();
	for (const item of items) {
		const value = item.machineId ?? item.machineLabel;
		if (value !== null)
			machines.set(value, { value, label: formatDisplayIdentifier(item.machineLabel ?? value) });
	}
	return [...machines.values()];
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
	const parts: string[] = [];
	if (item.harness && requester?.startsWith('…')) parts.push(item.harness);
	if (requester && requester !== parts.at(-1)) parts.push(requester);
	if (machine && machine !== parts.at(-1)) parts.push(machine);
	return parts.map((text) => ({ text }));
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
	readonly footer?: ReactNode;
	readonly loading: boolean;
	readonly unavailable?: boolean;
	readonly waitingCountIncomplete?: boolean;
	readonly historyCountIncomplete?: boolean;
	readonly historyUnavailable?: boolean;
	readonly header?: ReactNode;
	readonly items: readonly ApprovalWorkbenchItem[];
	readonly visible: readonly ApprovalWorkbenchItem[];
	readonly selectedId: string | null;
	readonly waitingCount: number;
	readonly status: M2ApprovalsStatusFilter;
	readonly filters: ApprovalsQueueFilters;
	readonly onStatusChange: (status: M2ApprovalsStatusFilter) => void;
	readonly onFilter: (filters: ApprovalsQueueFilters) => void;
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
	const hideHistoryCounts =
		unavailable === true || historyUnavailable === true || props.historyCountIncomplete === true;
	const hideAllCount = hideHistoryCounts || props.waitingCountIncomplete === true;
	const machines = machineOptions(items);
	const workspaces = workspaceOptions(items);
	const [phoneFiltersOpen, setPhoneFiltersOpen] = useState(false);
	const facetFiltersId = useId();
	const hasFacetFilter =
		filters.kind.length > 0 || filters.machine.length > 0 || filters.workspace.length > 0;
	const hasActiveFilter = filters.query.trim().length > 0 || hasFacetFilter;
	const showPhoneFilters = phoneFiltersOpen || hasFacetFilter;
	return (
		<div className="flex min-h-full min-w-0 flex-1 flex-col px-3 pt-2.5 pb-3">
			{props.header}
			<Tabs
				value={status}
				onValueChange={(value: unknown): void => {
					if (value === 'waiting' || value === 'terminal' || value === 'all')
						props.onStatusChange(value);
				}}
			>
				<TabsList aria-label="Filter by status" layout="workbench">
					<TabsTrigger phoneHitbox size="sm" value="waiting">
						<ClockIcon className="size-3.5" aria-hidden="true" />
						{unavailable
							? 'Waiting'
							: `Waiting ${String(waitingCount)}${props.waitingCountIncomplete ? '+' : ''}`}
					</TabsTrigger>
					<TabsTrigger phoneHitbox size="sm" value="terminal">
						<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
						{hideHistoryCounts ? 'Decided' : `Decided ${String(items.length - waitingCount)}`}
					</TabsTrigger>
					<TabsTrigger phoneHitbox size="sm" value="all">
						<ListIcon className="size-3.5" aria-hidden="true" />
						{hideAllCount ? 'All' : `All ${String(items.length)}`}
					</TabsTrigger>
				</TabsList>
			</Tabs>
			<div className="mt-phone-hitbox-gap mb-2.5 flex min-w-0 items-center gap-phone-hitbox-gap">
				<div className="min-w-0 flex-1">
					<SearchInput
						surface="workbench"
						searchSize="compact"
						aria-label="Search approvals"
						placeholder="Search requests…"
						value={filters.query}
						onValueChange={(query): void => onFilter({ ...filters, query })}
					/>
				</div>
				<span className="shrink-0 sm:hidden">
					<Button
						type="button"
						variant="topbar-control"
						size="phone-control"
						phoneHitbox
						aria-label="Filter approvals"
						aria-expanded={showPhoneFilters}
						aria-controls={facetFiltersId}
						onClick={(): void => setPhoneFiltersOpen((open) => !open)}
					>
						<SlidersHorizontalIcon aria-hidden="true" className="size-4" />
						{hasFacetFilter ? (
							<span
								className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
								aria-hidden="true"
							/>
						) : null}
					</Button>
				</span>
			</div>
			<div
				id={facetFiltersId}
				className={cn(
					'mb-2.5 min-w-0 flex-wrap gap-1.5',
					showPhoneFilters ? 'flex' : 'hidden sm:flex',
				)}
			>
				<QueueFilter
					label="Kind"
					value={filters.kind}
					options={uniqueOptions(items.map((item: ApprovalWorkbenchItem): string => item.label))}
					onSelect={(kind: string): void => onFilter({ ...filters, kind })}
				/>
				{machines.length > 0 ? (
					<QueueFilter
						label="Machine"
						value={filters.machine}
						options={machines}
						onSelect={(machine: string): void => onFilter({ ...filters, machine })}
					/>
				) : null}
				{workspaces.length > 0 ? (
					<QueueFilter
						label="Workspace"
						value={filters.workspace}
						options={workspaces}
						onSelect={(workspace: string): void => onFilter({ ...filters, workspace })}
					/>
				) : null}
			</div>
			{visible.length === 0 && !loading && !unavailable ? (
				<div
					data-sb-first-content=""
					className="flex flex-col items-center gap-1 py-5 text-sm text-muted-foreground"
				>
					{hasActiveFilter ? (
						<>
							No approvals match.
							<button
								type="button"
								className="cursor-pointer text-primary-text hover:underline"
								onClick={(): void => onFilter(emptyApprovalsQueueFilters)}
							>
								Clear search and filters
							</button>
						</>
					) : status === 'terminal' ? (
						historyUnavailable === true ? (
							'Approval history could not be loaded right now.'
						) : (
							'No decided approvals yet.'
						)
					) : status === 'all' ? (
						'No approvals yet.'
					) : (
						'Nothing is waiting on you.'
					)}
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
