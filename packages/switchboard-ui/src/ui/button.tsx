// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ReactElement } from 'react';

import {
	ShortcutHint,
	type ShortcutHintVariant,
	type ShortcutKeyToken,
} from '../primitives/shortcut-hint';

const borderedInteractive =
	'border-border hover:bg-accent hover:border-border-strong active:bg-control-active active:border-border-strong';
const neutralInteractive =
	'hover:bg-accent hover:text-foreground active:bg-control-active active:text-foreground';

const buttonVariants = cva(
	'inline-flex shrink-0 items-center gap-2 rounded-md border border-transparent text-sm font-medium whitespace-nowrap transition duration-100 active:scale-98 motion-reduce:active:scale-100 disabled:active:scale-100 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([data-shortcut-glyph])]:size-4',
	{
		variants: {
			variant: {
				/** Solid primary call to action: white text on the solid blue token (WCAG AA). */
				default:
					'bg-primary-solid text-primary-solid-foreground font-semibold hover:bg-primary-solid/90 active:bg-primary-solid/80',
				secondary: ['bg-elevated text-foreground', borderedInteractive],
				outline: ['bg-transparent text-foreground', borderedInteractive],
				ghost: ['bg-transparent text-muted-foreground', neutralInteractive],
				'topbar-control': [
					'border-border-strong bg-input text-faint-foreground',
					neutralInteractive,
				],
				/** Ghost control whose resting text sits one step quieter (faint) than `ghost`. */
				'ghost-faint': ['bg-transparent text-faint-foreground', neutralInteractive],
				/** Low-emphasis destructive action (for example "Abort turn") beside tinted buttons. */
				'ghost-destructive':
					'bg-transparent text-destructive hover:bg-destructive-tint hover:text-destructive active:bg-destructive/25',
				/** Suggestion chip on the Request Bar: card-tinted surface with a subtle border. */
				chip: ['bg-card/60 text-muted-foreground border-border-subtle', neutralInteractive],
				/** One choice in a row of filters, tinted while `aria-pressed`. */
				'filter-pill':
					'bg-elevated/60 text-muted-foreground border-border gap-1.5 hover:bg-accent hover:text-foreground active:bg-control-active aria-pressed:border-primary-border aria-pressed:bg-primary-tint aria-pressed:text-primary-text',
				/** Unified solid red resting Tier 3 destructive action (for example "Revoke" or "Abort turn"). */
				destructive:
					'bg-destructive-surface text-destructive-foreground border-destructive-border font-semibold hover:bg-destructive-surface-hover active:bg-destructive-surface-hover/90',
				/** Clear red outline for Tier 1/2 negative actions (for example "Decline", "Remove", or "Sign out"). */
				'destructive-outline':
					'bg-transparent text-destructive-outline-text border-destructive-border hover:bg-destructive-tint hover:border-destructive-outline-text/75 active:bg-destructive-surface/30',
				/** Armed and modal solid red confirmation CTA with crisp rim and focus ring. */
				'destructive-solid':
					'bg-destructive-solid text-destructive-foreground border-destructive/75 font-semibold ring-2 ring-destructive-border hover:bg-destructive-surface-hover active:bg-destructive-surface-hover/90',
				positive:
					'bg-positive-tint text-positive border-positive-border font-semibold hover:bg-positive/20 active:bg-positive/30',
				'positive-solid':
					'bg-positive-solid text-positive-foreground font-semibold hover:bg-positive-solid/90 active:bg-positive-solid/80',
				/** Green outline for a secondary approval (for example "Allow for 10 min"). */
				'positive-outline':
					'bg-transparent text-positive border-positive-border hover:bg-positive-tint active:bg-positive/20',
				/** High-risk elevated approval (for example "Approve full access"): amber tint. */
				warning:
					'bg-warning-tint text-warning border-warning-border font-semibold hover:bg-warning/20 active:bg-warning/30',
				/** Solid high-risk confirmation (for example armed full-access passkey press): WCAG AA amber. */
				'warning-solid':
					'bg-warning-solid text-warning-foreground font-semibold hover:bg-warning-solid/90 active:bg-warning-solid/80',
				/** Composer-tinted Cancel shown in the Request Bar while a view streams. */
				'composer-cancel':
					'bg-composer-tint text-composer border-composer-border hover:bg-composer-tint hover:border-composer hover:text-foreground active:bg-composer/25',
			},
			size: {
				default: 'h-9 px-3.5 text-sm',
				'2xs': 'h-6 px-2 text-xs',
				xs: 'h-7 px-2.5 text-xs',
				sm: 'h-8 px-2.5 text-xs',
				/** As tall as `sm` for a short label; a long one wraps inside its container, never cut. */
				'sm-wrap':
					'h-auto min-h-8 max-w-full min-w-0 shrink px-2.5 py-1 text-xs whitespace-normal wrap-anywhere',
				/** Ceremony CTA height: 3rem = 42px at the 14px root font-size (>=40px). */
				lg: 'h-12 px-4 text-sm',
				/** Touch-target height used by ceremony actions on phone viewports (3.25rem = 45.5px at 14px root). */
				xl: 'h-13 px-4 text-sm',
				'phone-control': 'size-phone-control p-0',
				'phone-control-label': 'h-phone-control px-2.5 text-xs',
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
		compoundVariants: [
			{
				variant: 'filter-pill',
				size: 'sm',
				class: 'gap-1 px-1.5',
			},
		],
		defaultVariants: {
			variant: 'default',
			size: 'default',
			shape: 'default',
			align: 'center',
			phoneHitbox: false,
		},
	},
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;

const SOLID_BUTTON_VARIANTS: ReadonlySet<ButtonVariant> = new Set([
	'default',
	'destructive',
	'destructive-solid',
	'positive-solid',
	'warning-solid',
]);

function shortcutVariantForButton(variant: ButtonVariant): ShortcutHintVariant {
	return SOLID_BUTTON_VARIANTS.has(variant) ? 'on-solid' : 'on-subtle';
}

export type ButtonProps = ButtonPrimitive.Props &
	VariantProps<typeof buttonVariants> & {
		readonly shortcut?: readonly ShortcutKeyToken[] | undefined;
	};

export function Button({
	className,
	variant = 'default',
	size = 'default',
	shape = 'default',
	align = 'center',
	phoneHitbox = false,
	shortcut,
	children,
	...props
}: ButtonProps): ReactElement {
	return (
		<ButtonPrimitive
			data-slot="button"
			className={cn(buttonVariants({ variant, size, shape, align, phoneHitbox, className }))}
			{...props}
		>
			{children}
			{shortcut !== undefined && shortcut.length > 0 ? (
				<ShortcutHint
					keys={shortcut}
					variant={shortcutVariantForButton(variant ?? 'default')}
					desktopOnly
					className="ml-0.5"
				/>
			) : null}
		</ButtonPrimitive>
	);
}

export { buttonVariants };
