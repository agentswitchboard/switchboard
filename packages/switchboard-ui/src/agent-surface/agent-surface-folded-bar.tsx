import { SparklesIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '../ui/button';
import type { AgentSurfaceFoldedPresentation } from './agent-surface-layout';

export interface AgentSurfaceFoldedBarProps {
	readonly presentation: AgentSurfaceFoldedPresentation;
	/** The task and its state in one line (R5), for example "Draft waiting · New workspace · ⌘K". */
	readonly foldedLine: string;
	readonly onOpen: () => void;
}

/**
 * The folded agent surface: one line naming the task and its state where the surface lives. In the
 * pane it is an island line at the top of the main view, floating a small pill, docked a narrow
 * strip (or, below 1100px, a tab on the right edge). Activating it reopens the surface.
 */
export function AgentSurfaceFoldedBar(props: AgentSurfaceFoldedBarProps): ReactElement {
	switch (props.presentation) {
		case 'pane-line':
			return (
				<Button
					type="button"
					variant="outline"
					align="start"
					className="w-full"
					aria-expanded={false}
					data-agent-surface-reopen=""
					onClick={props.onOpen}
				>
					<SparklesIcon aria-hidden="true" />
					<span className="truncate">{props.foldedLine}</span>
				</Button>
			);
		case 'pill':
			return (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					shape="pill"
					aria-expanded={false}
					data-agent-surface-reopen=""
					onClick={props.onOpen}
				>
					<SparklesIcon aria-hidden="true" />
					<span className="truncate">{props.foldedLine}</span>
				</Button>
			);
		case 'dock-strip':
		case 'dock-tab':
			return (
				<button
					type="button"
					aria-expanded={false}
					data-agent-surface-reopen=""
					data-agent-folded-text="vertical"
					className="flex h-full w-full flex-col items-center gap-2 border-l border-border-subtle bg-card px-2 py-3 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					onClick={props.onOpen}
				>
					<SparklesIcon aria-hidden="true" className="size-4 shrink-0" />
					<span data-agent-folded-line="">{props.foldedLine}</span>
				</button>
			);
	}
}
