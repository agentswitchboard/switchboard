// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

import { semanticBadgeToneClasses } from '../tokens/semantic-tones';
const badgeVariants = cva(
	'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
	{
		variants: {
			variant: {
				...semanticBadgeToneClasses,
				/** @deprecated Use info for workspace badges. */
				accent: semanticBadgeToneClasses.info,
			},
			/** Monospaced label for identifiers (workspace names, machine IDs). */
			mono: {
				true: 'font-mono',
				false: '',
			},
		},
		defaultVariants: {
			variant: 'neutral',
			mono: false,
		},
	},
);

export type BadgeProps = ComponentProps<'span'> &
	VariantProps<typeof badgeVariants> & {
		readonly dot?: boolean;
	};

export function Badge({
	className,
	variant = 'neutral',
	mono = false,
	dot = false,
	children,
	...props
}: BadgeProps): ReactElement {
	return (
		<span data-slot="badge" className={cn(badgeVariants({ variant, mono, className }))} {...props}>
			{dot ? <span className="size-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
			{children}
		</span>
	);
}

export { badgeVariants };
