import { CheckIcon, CopyIcon, PlusIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';

export interface WorkspaceListItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly status: string;
}

export interface AuditChangeRow {
	readonly id: string;
	readonly when: string;
	readonly actor: string;
	readonly change: string;
	readonly target: string;
}

export interface WorkspacesPanelProps {
	readonly workspaces: readonly WorkspaceListItem[];
	readonly audit: readonly AuditChangeRow[];
	readonly onNewWorkspace: () => void;
	readonly onCopyWorkspaceId?: (workspaceId: string) => void;
}

export function WorkspacesPanel(props: WorkspacesPanelProps): ReactElement {
	const [copiedId, setCopiedId] = useState<string | null>(null);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-xl font-semibold tracking-tight text-foreground">Workspaces</h2>
				<Button type="button" onClick={props.onNewWorkspace}>
					<PlusIcon className="size-4" />
					<span>New workspace</span>
				</Button>
			</div>

			<Card className="overflow-hidden p-0">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Active Workspaces ({props.workspaces.length})
				</div>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Description</TableHead>
							<TableHead>ID</TableHead>
							<TableHead>Status</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.workspaces.map((ws) => (
							<TableRow key={ws.id}>
								<TableCell className="font-semibold">{ws.name}</TableCell>
								<TableCell className="text-muted-foreground">{ws.description}</TableCell>
								<TableCell>
									<button
										type="button"
										title="Copy workspace ID"
										onClick={(): void => {
											setCopiedId(ws.id);
											props.onCopyWorkspaceId?.(ws.id);
											window.setTimeout(() => {
												setCopiedId((prev) => (prev === ws.id ? null : prev));
											}, 1500);
										}}
										className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										<span>{ws.id}</span>
										{copiedId === ws.id ? (
											<CheckIcon className="size-3 text-positive" />
										) : (
											<CopyIcon className="size-3" />
										)}
									</button>
								</TableCell>
								<TableCell>
									<Badge variant="positive" dot>
										{ws.status}
									</Badge>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>

			<Card className="overflow-hidden p-0">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Recent Changes
				</div>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>When</TableHead>
							<TableHead>Actor</TableHead>
							<TableHead>Change</TableHead>
							<TableHead>Target</TableHead>
							<TableHead>ID</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.audit.map((row) => (
							<TableRow key={row.id}>
								<TableCell className="text-faint-foreground">{row.when}</TableCell>
								<TableCell>{row.actor}</TableCell>
								<TableCell className="font-medium">{row.change}</TableCell>
								<TableCell className="text-muted-foreground">{row.target}</TableCell>
								<TableCell className="font-mono text-xs text-faint-foreground tabular-nums">
									{row.id}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>
		</div>
	);
}
