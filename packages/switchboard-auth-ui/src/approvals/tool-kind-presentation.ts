import {
	ArrowRightLeftIcon,
	BrainIcon,
	FilePenLineIcon,
	FileTextIcon,
	GlobeIcon,
	SearchIcon,
	ShieldAlertIcon,
	SlidersHorizontalIcon,
	TerminalIcon,
	Trash2Icon,
	type LucideIcon,
} from 'lucide-react';

import type { ToolRequestOffer } from './approval-schema';

/** The agent's word for what its tool does. It picks an icon and a heading, never what is shown. */
export const toolKindPresentation = {
	execute: { heading: 'Execute', Icon: TerminalIcon },
	edit: { heading: 'Edit', Icon: FilePenLineIcon },
	delete: { heading: 'Delete', Icon: Trash2Icon },
	read: { heading: 'Read', Icon: FileTextIcon },
	move: { heading: 'Move', Icon: ArrowRightLeftIcon },
	search: { heading: 'Search', Icon: SearchIcon },
	fetch: { heading: 'Fetch', Icon: GlobeIcon },
	think: { heading: 'Think', Icon: BrainIcon },
	switchMode: { heading: 'Switch mode', Icon: SlidersHorizontalIcon },
	other: { heading: 'Tool request', Icon: ShieldAlertIcon },
} as const satisfies Readonly<
	Record<ToolRequestOffer['kind'], { readonly heading: string; readonly Icon: LucideIcon }>
>;
