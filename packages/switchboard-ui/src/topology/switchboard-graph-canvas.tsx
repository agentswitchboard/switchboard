import { Dialog } from '@base-ui/react/dialog';
import {
	Background,
	Controls,
	Handle,
	Position,
	ReactFlow,
	type Edge,
	type Node,
	type NodeProps,
	type NodeTypes,
} from '@xyflow/react';
import { cn } from 'cn';
import { Maximize2Icon, Minimize2Icon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

export interface SwitchboardGraphNodeData extends Record<string, unknown> {
	readonly kindLabel: string;
	readonly title: string;
	readonly subtitle: string;
	readonly statusLabel?: string;
	readonly statusTone?: 'positive' | 'warning' | 'destructive' | 'neutral';
	readonly interactive?: boolean;
	readonly selected?: boolean;
}

export type SwitchboardGraphNode = Node<SwitchboardGraphNodeData, 'switchboardCard'>;

function SwitchboardNodeCard({ data }: NodeProps<SwitchboardGraphNode>): ReactElement {
	return (
		<div
			className={cn(
				'min-w-44 rounded-lg border bg-card px-3.5 py-2.5 text-left text-foreground transition-colors',
				data.selected === true
					? 'border-primary ring-2 ring-primary/25'
					: 'border-border hover:border-border-strong',
				data.interactive === true ? 'cursor-pointer' : 'cursor-default',
			)}
		>
			<Handle type="target" position={Position.Left} />
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium uppercase tracking-wider text-faint-foreground">
					{data.kindLabel}
				</span>
				{data.statusLabel !== undefined ? (
					<Badge variant={data.statusTone ?? 'neutral'} dot>
						{data.statusLabel}
					</Badge>
				) : null}
			</div>
			<div className="mt-1 text-sm font-semibold text-foreground">{data.title}</div>
			<div className="mt-0.5 text-xs text-faint-foreground">{data.subtitle}</div>
			<Handle type="source" position={Position.Right} />
		</div>
	);
}

const nodeTypes: NodeTypes = {
	switchboardCard: SwitchboardNodeCard,
};

const GRAPH_FRAME_CLASS =
	'relative overflow-hidden rounded-lg border border-border-subtle bg-input';
const GRAPH_TOGGLE_POSITION = 'absolute top-3 right-3 z-10';

export interface SwitchboardGraphCanvasProps {
	readonly nodes: readonly SwitchboardGraphNode[];
	readonly edges: readonly Edge[];
	readonly onSelectNode?: (nodeId: string) => void;
	readonly className?: string;
}

/**
 * Reusable lazy client-only @xyflow/react canvas for Switchboard fleet maps
 * (Machine <-> Workspace topology, OAuth permissions, tool policies, agent routing).
 */
export function SwitchboardGraphCanvas({
	nodes,
	edges,
	onSelectNode,
	className,
}: SwitchboardGraphCanvasProps): ReactElement {
	const [expanded, setExpanded] = useState(false);
	const graph = (
		<ReactFlow
			nodes={[...nodes]}
			edges={[...edges]}
			nodeTypes={nodeTypes}
			fitView
			proOptions={{ hideAttribution: true }}
			onNodeClick={(_event, node): void => {
				if (node.data.interactive === true) {
					onSelectNode?.(node.id);
				}
			}}
		>
			<Background gap={20} size={1} />
			<Controls showInteractive={false} />
		</ReactFlow>
	);

	return (
		<Dialog.Root open={expanded} onOpenChange={setExpanded}>
			<div
				data-sb-topology-canvas=""
				className={cn(GRAPH_FRAME_CLASS, 'min-h-80 w-full', className)}
			>
				<div className={GRAPH_TOGGLE_POSITION}>
					<Dialog.Trigger
						render={<Button type="button" variant="secondary" size="icon" />}
						aria-label="Expand map"
					>
						<Maximize2Icon className="size-4" aria-hidden="true" />
					</Dialog.Trigger>
				</div>
				{expanded ? null : graph}
			</div>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-backdrop backdrop-blur-xs" />
				<Dialog.Viewport className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-6">
					<Dialog.Popup
						data-sb-topology-canvas=""
						className={cn(GRAPH_FRAME_CLASS, 'pointer-events-auto h-4/5 w-4/5')}
					>
						<Dialog.Title className="sr-only">Expanded map</Dialog.Title>
						<div className={GRAPH_TOGGLE_POSITION}>
							<Dialog.Close
								render={<Button type="button" variant="secondary" size="icon" />}
								aria-label="Exit expanded map"
							>
								<Minimize2Icon className="size-4" aria-hidden="true" />
							</Dialog.Close>
						</div>
						{expanded ? graph : null}
					</Dialog.Popup>
				</Dialog.Viewport>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
