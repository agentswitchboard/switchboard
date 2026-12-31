// 24x24 icon paths copied from lucide-react 1.59.0 (ISC; command & corner-down-left Feather MIT); see THIRD_PARTY_NOTICES.md.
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

const SHORTCUT_GLYPH_PATH = {
	mod: 'M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3',
	enter: 'M20 4v7a4 4 0 0 1-4 4H4M9 10l-5 5 5 5',
	shift:
		'M9 19a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-6a1 1 0 0 1 1-1h3.293a.707.707 0 0 0 .5-1.207l-7.086-7.086a1 1 0 0 0-1.414 0l-7.086 7.086a.707.707 0 0 0 .5 1.207H8a1 1 0 0 1 1 1z',
	alt: 'M14 3h7M3 3h5.28a1 1 0 0 1 .948.684l5.544 16.632a1 1 0 0 0 .949.684H21',
} as const;

const SHORTCUT_TOKEN_LABEL = {
	mod: '⌘',
	enter: '↵',
	esc: 'Esc',
	shift: '⇧',
	alt: '⌥',
} as const;

export function formatShortcutAccessibleLabel(keys: readonly ShortcutKeyToken[]): string {
	return keys
		.map((token) => (token.kind === 'key' ? token.label : SHORTCUT_TOKEN_LABEL[token.kind]))
		.join('');
}

function renderShortcutToken(token: ShortcutKeyToken, index: number): ReactElement {
	if (token.kind === 'esc' || token.kind === 'key') {
		return <span key={index}>{token.kind === 'esc' ? 'Esc' : token.label}</span>;
	}
	return (
		<svg
			key={index}
			viewBox="0 0 24 24"
			className="size-shortcut-icon"
			aria-hidden="true"
			data-shortcut-glyph={token.kind}
		>
			<path d={SHORTCUT_GLYPH_PATH[token.kind]} />
		</svg>
	);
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
	return (
		<kbd
			data-slot="shortcut-hint"
			data-variant={variant}
			data-desktop-only={desktopOnly ? '' : undefined}
			aria-hidden={accessibleText ? undefined : true}
			className={className}
		>
			{accessibleText ? (
				<>
					<span aria-hidden="true">{visualTokens}</span>
					<span className="sr-only">{formatShortcutAccessibleLabel(keys)}</span>
				</>
			) : (
				visualTokens
			)}
		</kbd>
	);
}
