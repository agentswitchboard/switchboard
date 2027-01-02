import { Dialog } from '@base-ui/react/dialog';
import {
	Background,
	Handle,
	Panel,
	Position,
	ReactFlow,
	useReactFlow,
	type Edge,
	type Node,
	type NodeProps,
	type NodeTypes,
	type ReactFlowInstance,
} from '@xyflow/react';
import { cn } from 'cn';
import { Maximize2Icon, MaximizeIcon, Minimize2Icon, MinusIcon, PlusIcon } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';

import { StatusBadge } from '../chips/status-badge';
import type { StatusBadgeTone } from '../tokens/semantic-tones';
import { Button } from '../ui/button';
import { IconTooltip } from '../ui/tooltip';

export interface SwitchboardGraphNodeData extends Record<string, unknown> {
	readonly kindLabel: string;
	readonly title: string;
	readonly subtitle: string;
	readonly statusLabel?: string;
	readonly statusTone?: StatusBadgeTone;
	readonly statusDot?: boolean;
	readonly interactive?: boolean;
	readonly selected?: boolean;
}

export type SwitchboardGraphEdge = Edge;
export type SwitchboardGraphNode = Node<SwitchboardGraphNodeData, 'switchboardCard'>;

function SwitchboardNodeCard({ data }: NodeProps<SwitchboardGraphNode>): ReactElement {
	return (
		<div
			className={cn(
				'min-w-44 max-w-64 rounded-lg border bg-card px-3.5 py-2.5 text-left wrap-anywhere text-foreground transition-colors',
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
					<StatusBadge tone={data.statusTone ?? 'neutral'} dot={data.statusDot !== false}>
						{data.statusLabel}
					</StatusBadge>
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
const FIT_VIEW_OPTIONS = { padding: 0.22, maxZoom: 1 } as const;

function TopologyControls(): ReactElement {
	const { zoomIn, zoomOut, fitView } = useReactFlow();
	return (
		<Panel position="bottom-left" className="flex flex-col gap-1">
			<IconTooltip label="Zoom in" side="right">
				<Button
					type="button"
					variant="secondary"
					size="icon-xs"
					aria-label="Zoom in"
					onClick={(): void => {
						void zoomIn();
					}}
				>
					<PlusIcon aria-hidden="true" />
				</Button>
			</IconTooltip>
			<IconTooltip label="Zoom out" side="right">
				<Button
					type="button"
					variant="secondary"
					size="icon-xs"
					aria-label="Zoom out"
					onClick={(): void => {
						void zoomOut();
					}}
				>
					<MinusIcon aria-hidden="true" />
				</Button>
			</IconTooltip>
			<IconTooltip label="Fit view" side="right">
				<Button
					type="button"
					variant="secondary"
					size="icon-xs"
					aria-label="Fit view"
					onClick={(): void => {
						void fitView(FIT_VIEW_OPTIONS);
					}}
				>
					<MaximizeIcon aria-hidden="true" />
				</Button>
			</IconTooltip>
		</Panel>
	);
}

export interface SwitchboardGraphCanvasProps {
	readonly nodes: readonly SwitchboardGraphNode[];
	readonly edges: readonly SwitchboardGraphEdge[];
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
	const flowInstanceRef = useRef<ReactFlowInstance<
		SwitchboardGraphNode,
		SwitchboardGraphEdge
	> | null>(null);
	const observeCanvasResize = useCallback(
		(node: HTMLDivElement | null): (() => void) | undefined => {
			if (node === null || typeof ResizeObserver === 'undefined') return undefined;
			const initialRect = node.getBoundingClientRect();
			let lastWidth = Math.round(initialRect.width);
			let lastHeight = Math.round(initialRect.height);
			let frameId: number | null = null;
			const observer = new ResizeObserver((entries): void => {
				const entry = entries.at(-1);
				if (entry === undefined) return;
				const nextWidth = Math.round(entry.contentRect.width);
				const nextHeight = Math.round(entry.contentRect.height);
				if (nextWidth <= 0 || nextHeight <= 0) return;
				if (nextWidth === lastWidth && nextHeight === lastHeight) return;
				lastWidth = nextWidth;
				lastHeight = nextHeight;
				if (typeof requestAnimationFrame === 'function') {
					if (frameId !== null) cancelAnimationFrame(frameId);
					frameId = requestAnimationFrame((): void => {
						frameId = null;
						void flowInstanceRef.current?.fitView(FIT_VIEW_OPTIONS);
					});
					return;
				}
				void flowInstanceRef.current?.fitView(FIT_VIEW_OPTIONS);
			});
			observer.observe(node);
			return (): void => {
				if (frameId !== null) cancelAnimationFrame(frameId);
				observer.disconnect();
			};
		},
		[],
	);
	const flowNodes = useMemo(() => [...nodes], [nodes]);
	const flowEdges = useMemo(() => [...edges], [edges]);
	const graph = (
		<ReactFlow
			nodes={flowNodes}
			edges={flowEdges}
			nodeTypes={nodeTypes}
			fitView
			fitViewOptions={FIT_VIEW_OPTIONS}
			minZoom={0.35}
			maxZoom={1.5}
			proOptions={{ hideAttribution: true }}
			onInit={(instance): void => {
				flowInstanceRef.current = instance;
			}}
			onNodeClick={(_event, node): void => {
				if (node.data.interactive === true) {
					onSelectNode?.(node.id);
				}
			}}
		>
			<Background gap={20} size={1} />
			<TopologyControls />
		</ReactFlow>
	);

	return (
		<Dialog.Root open={expanded} onOpenChange={setExpanded}>
			<div
				ref={observeCanvasResize}
				data-sb-topology-canvas=""
				className={cn(GRAPH_FRAME_CLASS, 'h-full min-h-80 w-full flex-1', className)}
			>
				<div className={GRAPH_TOGGLE_POSITION}>
					<IconTooltip label="Expand map" side="left">
						<Dialog.Trigger
							render={<Button type="button" variant="secondary" size="icon" />}
							aria-label="Expand map"
						>
							<Maximize2Icon className="size-4" aria-hidden="true" />
						</Dialog.Trigger>
					</IconTooltip>
				</div>
				<div className="absolute inset-0">{expanded ? null : graph}</div>
			</div>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-backdrop backdrop-blur-xs" />
				<Dialog.Viewport className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-6">
					<Dialog.Popup
						ref={observeCanvasResize}
						data-sb-topology-canvas=""
						className={cn(GRAPH_FRAME_CLASS, 'pointer-events-auto h-4/5 w-4/5')}
					>
						<Dialog.Title className="sr-only">Expanded map</Dialog.Title>
						<div className={GRAPH_TOGGLE_POSITION}>
							<IconTooltip label="Exit expanded map" side="left">
								<Dialog.Close
									render={<Button type="button" variant="secondary" size="icon" />}
									aria-label="Exit expanded map"
								>
									<Minimize2Icon className="size-4" aria-hidden="true" />
								</Dialog.Close>
							</IconTooltip>
						</div>
						<div className="absolute inset-0">{expanded ? graph : null}</div>
					</Dialog.Popup>
				</Dialog.Viewport>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
