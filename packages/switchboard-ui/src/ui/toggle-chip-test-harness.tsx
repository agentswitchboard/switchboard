import type { ReactElement } from 'react';

import { ToggleChip } from './toggle-chip';
import { IconTooltip } from './tooltip';

export function TooltipChip(props: { readonly onToggle: () => void }): ReactElement {
	return (
		<IconTooltip label="Change access">
			<ToggleChip label="Workspace" checked onToggle={props.onToggle} />
		</IconTooltip>
	);
}
