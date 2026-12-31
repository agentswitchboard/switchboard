import { cva } from 'class-variance-authority';
export const dropdownMenuTriggerVariants = cva('', {
	variants: {
		variant: {
			/** Base UI's unstyled trigger, as exported before variants existed. */
			unstyled: '',
			/** Bordered rail selector (organization switcher). */
			'rail-select':
				'flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border-subtle bg-card/40 px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring',
			/** Full-width rail row (account menu) that highlights on hover. */
			row: 'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-ring',
			/** The top bar's organization mark over the rail (opens the organization switcher). */
			'rail-icon':
				'grid cursor-pointer place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45',
			/** The rail's circular account avatar (opens the account menu). */
			'rail-avatar':
				'grid cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
			/** 26px agent-header control (the location menu: current location icon and a caret). */
			'agent-control':
				'inline-flex h-agent-control cursor-pointer items-center gap-0.5 rounded-md border border-wb-border bg-elevated pr-1 pl-1.5 text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground',
			/** The label inside a filter chip, beside its independent clear button. */
			'filter-chip':
				'flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring',
			/** Chevron half of a positive split button (`Allow once | ▾`). */
			'positive-split':
				'inline-flex cursor-pointer items-center justify-center rounded-r-md border-y border-r border-positive-border bg-positive-tint px-2 text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
		},
	},
	defaultVariants: {
		variant: 'unstyled',
	},
});
