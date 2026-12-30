import {
	FilterBar,
	FilterChip,
	FilterPicker,
	type FilterPickerOption,
} from '@agent-collaboration/switchboard-ui/ui/filter-picker';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui/ui/tabs';
import { CheckCircle2Icon, ClockIcon, LayersIcon, ListIcon } from 'lucide-react';
import { useRef, type ReactElement, type ReactNode } from 'react';

export type M2ApprovalsStatusFilter = 'all' | 'waiting' | 'terminal';

interface ApprovalInboxFiltersProps {
	readonly status: M2ApprovalsStatusFilter;
	readonly counts: Readonly<Record<M2ApprovalsStatusFilter, number>>;
	readonly workspace: string;
	readonly workspaces: readonly FilterPickerOption[];
	readonly onStatusChange: (status: M2ApprovalsStatusFilter) => void;
	readonly onWorkspaceChange: (workspace: string) => void;
	readonly children: ReactNode;
}

export function ApprovalInboxFilters(props: ApprovalInboxFiltersProps): ReactElement {
	const pickerTriggerRef = useRef<HTMLButtonElement>(null);
	const selectedWorkspace = props.workspaces.find(
		(workspace) => workspace.value === props.workspace,
	);
	return (
		<Tabs
			value={props.status}
			onValueChange={(value): void => {
				if (value === 'waiting' || value === 'terminal' || value === 'all')
					props.onStatusChange(value);
			}}
		>
			<FilterBar
				sticky
				primary={
					<TabsList aria-label="Filter by status" layout="inline">
						<TabsTrigger size="sm" value="waiting">
							<ClockIcon className="size-3.5" aria-hidden="true" />
							<span>
								Waiting (<span className="tabular-nums">{props.counts.waiting}</span>)
							</span>
						</TabsTrigger>
						<TabsTrigger size="sm" value="terminal">
							<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
							<span>
								Decided (<span className="tabular-nums">{props.counts.terminal}</span>)
							</span>
						</TabsTrigger>
						<TabsTrigger size="sm" value="all">
							<ListIcon className="size-3.5" aria-hidden="true" />
							<span>
								All (<span className="tabular-nums">{props.counts.all}</span>)
							</span>
						</TabsTrigger>
					</TabsList>
				}
				controls={
					props.workspaces.length > 0 ? (
						<FilterPicker
							ref={pickerTriggerRef}
							label="Workspace"
							ariaLabel="Filter by workspace"
							icon={<LayersIcon aria-hidden="true" />}
							value={props.workspace}
							options={[
								{ value: 'all', label: 'All workspaces', count: props.counts.all },
								...props.workspaces,
							]}
							searchPlaceholder="Filter workspaces…"
							onValueChange={props.onWorkspaceChange}
						/>
					) : undefined
				}
				chips={
					props.workspace === 'all' ? undefined : (
						<FilterChip
							label="Workspace"
							value={selectedWorkspace?.label ?? props.workspace}
							onClear={(): void => {
								props.onWorkspaceChange('all');
								pickerTriggerRef.current?.focus();
							}}
						/>
					)
				}
			/>
			<TabsContent key={props.status === 'terminal' ? 'decided' : 'open'} value={props.status}>
				{props.children}
			</TabsContent>
		</Tabs>
	);
}
