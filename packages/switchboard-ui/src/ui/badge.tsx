// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactElement } from 'react';

const badgeVariants = cva(
	'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
	{
		variants: {
			variant: {
				neutral: 'border-border-subtle bg-accent/60 text-muted-foreground',
				positive: 'border-positive-border bg-positive-tint text-positive',
				warning: 'border-warning-border bg-warning-tint text-warning',
				destructive: 'border-destructive-border bg-destructive-tint text-destructive',
				accent: 'border-primary/30 bg-primary-tint text-primary-text',
				composer: 'border-composer-border bg-composer-tint text-composer',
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
