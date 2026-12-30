import { cn } from 'cn';
import { ArrowBigUpIcon, CommandIcon, CornerDownLeftIcon, OptionIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export type ShortcutKeyToken =
	| { readonly kind: 'mod' }
	| { readonly kind: 'enter' }
	| { readonly kind: 'esc' }
	| { readonly kind: 'shift' }
	| { readonly kind: 'alt' }
	| { readonly kind: 'key'; readonly label: string };

export type ShortcutHintVariant = 'surface' | 'on-solid' | 'on-subtle';

export interface ShortcutHintProps {
	readonly keys: readonly ShortcutKeyToken[];
	readonly variant?: ShortcutHintVariant;
	readonly desktopOnly?: boolean;
	readonly accessibleText?: boolean;
	readonly className?: string;
}

function formatShortcutTokenLabel(token: ShortcutKeyToken): string {
	switch (token.kind) {
		case 'mod':
			return '⌘';
		case 'enter':
			return '↵';
		case 'esc':
			return 'Esc';
		case 'shift':
			return '⇧';
		case 'alt':
			return '⌥';
		case 'key':
			return token.label;
		default:
			return token satisfies never;
	}
}

export function formatShortcutAccessibleLabel(keys: readonly ShortcutKeyToken[]): string {
	return keys.map(formatShortcutTokenLabel).join('');
}

function renderShortcutToken(token: ShortcutKeyToken, index: number): ReactElement {
	switch (token.kind) {
		case 'mod':
			return <CommandIcon key={index} className="size-shortcut-icon shrink-0" aria-hidden="true" />;
		case 'enter':
			return (
				<CornerDownLeftIcon
					key={index}
					className="size-shortcut-icon shrink-0"
					aria-hidden="true"
				/>
			);
		case 'esc':
			return <span key={index}>Esc</span>;
		case 'shift':
			return (
				<ArrowBigUpIcon key={index} className="size-shortcut-icon shrink-0" aria-hidden="true" />
			);
		case 'alt':
			return <OptionIcon key={index} className="size-shortcut-icon shrink-0" aria-hidden="true" />;
		case 'key':
			return <span key={index}>{token.label}</span>;
		default:
			return token satisfies never;
	}
}

function shortcutHintVariantClasses(variant: ShortcutHintVariant): string {
	switch (variant) {
		case 'surface':
			return 'rounded-sm border border-border-strong bg-elevated px-1.5 py-0.5 font-mono text-xs leading-none text-muted-foreground';
		case 'on-solid':
			return 'text-xs leading-none opacity-75';
		case 'on-subtle':
			return 'text-xs leading-none text-faint-foreground';
		default:
			return variant satisfies never;
	}
}

export function ShortcutHint({
	keys,
	variant = 'surface',
	desktopOnly = false,
	accessibleText = false,
	className,
}: ShortcutHintProps): ReactElement | null {
	if (keys.length === 0) return null;
	const visualTokens = keys.map(renderShortcutToken);
	const kbdClassName = cn(
		desktopOnly ? 'hidden sm:inline-flex' : 'inline-flex',
		'shrink-0 items-center gap-0.5',
		shortcutHintVariantClasses(variant),
		className,
	);
	if (accessibleText) {
		return (
			<kbd data-slot="shortcut-hint" data-variant={variant} className={kbdClassName}>
				<span aria-hidden="true" className="inline-flex items-center gap-0.5">
					{visualTokens}
				</span>
				<span className="sr-only">{formatShortcutAccessibleLabel(keys)}</span>
			</kbd>
		);
	}
	return (
		<kbd
			data-slot="shortcut-hint"
			data-variant={variant}
			aria-hidden="true"
			className={kbdClassName}
		>
			{visualTokens}
		</kbd>
	);
}
