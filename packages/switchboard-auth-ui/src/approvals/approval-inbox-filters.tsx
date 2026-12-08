import {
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
import { LayersIcon } from 'lucide-react';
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
			<div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border pb-3">
				<TabsList aria-label="Filter by status" className="w-auto grid-flow-col grid-cols-none">
					<TabsTrigger size="sm" value="waiting">
						Waiting ({props.counts.waiting})
					</TabsTrigger>
					<TabsTrigger size="sm" value="terminal">
						Decided ({props.counts.terminal})
					</TabsTrigger>
					<TabsTrigger size="sm" value="all">
						All ({props.counts.all})
					</TabsTrigger>
				</TabsList>
				{props.workspace === 'all' ? null : (
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:order-last max-sm:w-full">
						<FilterChip
							label="Workspace"
							value={selectedWorkspace?.label ?? props.workspace}
							onClear={(): void => {
								props.onWorkspaceChange('all');
								pickerTriggerRef.current?.focus();
							}}
						/>
					</div>
				)}
				{props.workspaces.length > 0 ? (
					<div className="ml-auto min-w-0 max-w-full">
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
					</div>
				) : null}
			</div>
			<TabsContent key={props.status === 'terminal' ? 'decided' : 'open'} value={props.status}>
				{props.children}
			</TabsContent>
		</Tabs>
	);
}
