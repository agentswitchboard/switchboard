import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/dropdown-menu';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui/ui/tabs';
import { ChevronDownIcon, LayersIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

export type M2ApprovalsStatusFilter = 'all' | 'waiting' | 'terminal';

interface ApprovalInboxFiltersProps {
	readonly status: M2ApprovalsStatusFilter;
	readonly counts: Readonly<Record<M2ApprovalsStatusFilter, number>>;
	readonly workspace: string;
	readonly workspaces: readonly { readonly value: string; readonly label: string }[];
	readonly onStatusChange: (status: M2ApprovalsStatusFilter) => void;
	readonly onWorkspaceChange: (workspace: string) => void;
	readonly children: ReactNode;
}

export function ApprovalInboxFilters(props: ApprovalInboxFiltersProps): ReactElement {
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
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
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
				{props.workspaces.length > 0 ? (
					<div className="ml-auto min-w-0 max-w-full">
						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label={
									selectedWorkspace === undefined
										? 'Filter by workspace'
										: `Filter by workspace: ${selectedWorkspace.label}`
								}
								render={<Button variant="outline" size="xs" className="max-w-full" />}
							>
								<LayersIcon aria-hidden="true" />
								<span className="max-w-32 truncate">{selectedWorkspace?.label ?? 'Workspace'}</span>
								<ChevronDownIcon aria-hidden="true" />
							</DropdownMenuTrigger>
							<DropdownMenuContent side="bottom" align="end">
								<DropdownMenuRadioGroup
									value={props.workspace}
									onValueChange={props.onWorkspaceChange}
								>
									<DropdownMenuRadioItem value="all">All workspaces</DropdownMenuRadioItem>
									{props.workspaces.map((workspace) => (
										<DropdownMenuRadioItem key={workspace.value} value={workspace.value}>
											<span className="max-w-60 truncate" title={workspace.label}>
												{workspace.label}
											</span>
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				) : null}
			</div>
			<TabsContent value={props.status}>{props.children}</TabsContent>
		</Tabs>
	);
}
