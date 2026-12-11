import { IconTooltip } from '@agent-collaboration/switchboard-ui/ui/tooltip';
import { SparklesIcon } from 'lucide-react';
import type { ReactElement } from 'react';

/**
 * The quiet mark beside a value the agent set (E7). An icon only, never a chip or a text label
 * (D8); its accessible name and its designed tooltip (Rule 4, never a native `title`) say
 * "Filled by agent" (R11).
 */
export function FilledByAgentIcon(): ReactElement {
	return (
		<IconTooltip label="Filled by agent" side="top">
			<span
				role="img"
				aria-label="Filled by agent"
				data-sb-filled-by-agent=""
				className="inline-flex shrink-0 text-primary"
			>
				<SparklesIcon className="size-3.5" aria-hidden="true" />
			</span>
		</IconTooltip>
	);
}
