// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ReactElement } from 'react';

const buttonVariants = cva(
	'inline-flex shrink-0 items-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-4',
	{
		variants: {
			variant: {
				/** Solid primary call to action: white text on the solid blue token (WCAG AA). */
				default:
					'bg-primary-solid text-primary-solid-foreground font-semibold hover:bg-primary-solid/90',
				secondary:
					'bg-elevated text-foreground border-border hover:bg-accent hover:border-border-strong',
				outline:
					'bg-transparent text-foreground border-border hover:bg-accent hover:border-border-strong',
				ghost: 'bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
				'topbar-control':
					'border-border-strong bg-input text-faint-foreground hover:bg-accent hover:text-foreground',
				/** Ghost control whose resting text sits one step quieter (faint) than `ghost`. */
				'ghost-faint': 'bg-transparent text-faint-foreground hover:bg-accent hover:text-foreground',
				/** Low-emphasis destructive action (for example "Abort turn") beside tinted buttons. */
				'ghost-destructive':
					'bg-transparent text-destructive hover:bg-destructive-tint hover:text-destructive',
				/** Suggestion chip on the Request Bar: card-tinted surface with a subtle border. */
				chip: 'bg-card/60 text-muted-foreground border-border-subtle hover:bg-accent hover:text-foreground',
				/** Tinted red stop (for example "Abort turn"), as heavy as `positive` and `warning`. */
				destructive:
					'bg-destructive-tint text-destructive border-destructive-border font-semibold hover:bg-destructive/20',
				/** Red outline for a refusal (for example "Decline" or "Deny"): lighter than the red stop. */
				'destructive-outline':
					'bg-transparent text-destructive border-destructive-border hover:bg-destructive-tint',
				'destructive-solid':
					'bg-destructive-solid text-destructive-foreground font-semibold hover:bg-destructive-solid/90',
				positive:
					'bg-positive-tint text-positive border-positive-border font-semibold hover:bg-positive/20',
				'positive-solid':
					'bg-positive-solid text-positive-foreground font-semibold hover:bg-positive-solid/90',
				/** Green outline for a secondary approval (for example "Allow for 10 min"). */
				'positive-outline':
					'bg-transparent text-positive border-positive-border hover:bg-positive-tint',
				/** High-risk elevated approval (for example "Approve full access"): amber tint. */
				warning:
					'bg-warning-tint text-warning border-warning-border font-semibold hover:bg-warning/20',
				/** Solid high-risk confirmation (for example armed full-access passkey press): WCAG AA amber. */
				'warning-solid':
					'bg-warning-solid text-warning-foreground font-semibold hover:bg-warning-solid/90',
				/** Composer-tinted Cancel shown in the Request Bar while a view streams. */
				'composer-cancel':
					'bg-composer-tint text-composer border-composer-border hover:bg-composer-tint hover:border-composer hover:text-foreground',
			},
			size: {
				default: 'h-9 px-3.5 text-sm',
				'2xs': 'h-6 px-2 text-xs',
				xs: 'h-7 px-2.5 text-xs',
				sm: 'h-8 px-2.5 text-xs',
				/** Ceremony CTA height: 3rem = 42px at the 14px root font-size (>=40px). */
				lg: 'h-12 px-4 text-sm',
				/** Touch-target height used by ceremony actions on phone viewports (3.25rem = 45.5px at 14px root). */
				xl: 'h-13 px-4 text-sm',
				'phone-control': 'size-phone-control p-0',
				icon: 'size-8 p-0',
				'icon-xs': 'size-7 p-0',
			},
			shape: {
				default: '',
				pill: 'rounded-full',
				/** Left half of a split button: square right edge so the trigger half sits flush. */
				'split-left': 'rounded-r-none',
			},
			align: {
				center: 'justify-center',
				start: 'justify-start',
			},
			/** Centres a 44px x 44px tap target on compact controls on phone viewports (`.sb-phone-hitbox`). */
			phoneHitbox: {
				true: 'sb-phone-hitbox',
				false: '',
			},
		},
		defaultVariants: {
			variant: 'default',
			size: 'default',
			shape: 'default',
			align: 'center',
			phoneHitbox: false,
		},
	},
);

export type ButtonProps = ButtonPrimitive.Props & VariantProps<typeof buttonVariants>;

export function Button({
	className,
	variant = 'default',
	size = 'default',
	shape = 'default',
	align = 'center',
	phoneHitbox = false,
	...props
}: ButtonProps): ReactElement {
	return (
		<ButtonPrimitive
			data-slot="button"
			className={cn(buttonVariants({ variant, size, shape, align, phoneHitbox, className }))}
			{...props}
		/>
	);
}

export { buttonVariants };
