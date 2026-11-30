// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ReactElement } from 'react';

const buttonVariants = cva(
	'inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-4',
	{
		variants: {
			variant: {
				default: 'bg-primary text-primary-foreground font-semibold hover:bg-primary/90',
				secondary:
					'bg-elevated text-foreground border-border hover:bg-accent hover:border-border-strong',
				outline:
					'bg-transparent text-foreground border-border hover:bg-accent hover:border-border-strong',
				ghost: 'bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
				destructive:
					'bg-destructive-tint text-destructive border-destructive-border hover:bg-destructive/20',
				'destructive-solid':
					'bg-destructive-solid text-destructive-foreground font-semibold hover:bg-destructive-solid/90',
				positive:
					'bg-positive-tint text-positive border-positive-border font-semibold hover:bg-positive/20',
			},
			size: {
				default: 'h-9 px-3.5 text-sm',
				sm: 'h-8 px-2.5 text-xs',
				lg: 'h-10 px-4 text-sm',
				icon: 'size-8 p-0',
			},
		},
		defaultVariants: {
			variant: 'default',
			size: 'default',
		},
	},
);

export type ButtonProps = ButtonPrimitive.Props & VariantProps<typeof buttonVariants>;

export function Button({
	className,
	variant = 'default',
	size = 'default',
	...props
}: ButtonProps): ReactElement {
	return (
		<ButtonPrimitive
			data-slot="button"
			className={cn(buttonVariants({ variant, size, className }))}
			{...props}
		/>
	);
}

export { buttonVariants };
