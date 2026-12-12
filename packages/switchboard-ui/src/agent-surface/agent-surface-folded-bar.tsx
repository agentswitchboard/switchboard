import { SparklesIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '../ui/button';
import type { AgentSurfaceFoldedPresentation } from './agent-surface-layout';

/**
 * The folded presentations that draw a bar: only the floating pill. Folded in the pane or docked,
 * nothing shows on the page (Rule 1, R5); the top bar's draft chip and `⌘K` reopen it instead.
 */
export type AgentSurfaceFoldedBarPresentation = Exclude<
	AgentSurfaceFoldedPresentation,
	'pane-line'
>;

export interface AgentSurfaceFoldedBarProps {
	readonly presentation: AgentSurfaceFoldedBarPresentation;
	/** The task and its state in one line (R5), for example "Draft waiting · New workspace · ⌘K". */
	readonly foldedLine: string;
	readonly onOpen: () => void;
}

/** The folded floating surface: a small pill where it last was. Activating it reopens the surface. */
export function AgentSurfaceFoldedBar(props: AgentSurfaceFoldedBarProps): ReactElement {
	return (
		<Button
			type="button"
			variant="secondary"
			size="sm"
			shape="pill"
			aria-expanded={false}
			data-agent-surface-reopen=""
			data-agent-folded-presentation={props.presentation}
			onClick={props.onOpen}
		>
			<SparklesIcon aria-hidden="true" />
			<span className="truncate">{props.foldedLine}</span>
		</Button>
	);
}
