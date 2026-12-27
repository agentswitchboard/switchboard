import { cn } from 'cn';
import { useSyncExternalStore, type MouseEvent, type ReactElement } from 'react';

import { SOFTWARE_KEYBOARD_VIEWPORT_LOSS_PX } from './phone-keyboard-viewport';
import type { ResolvedShellNavItem } from './shell-navigation-items';
import { handleShellNavClick, routePreloadEvents } from './shell-navigation-parts';
import type { SwitchboardShellProps } from './switchboard-shell';

/** `<input>` types that never raise a software keyboard. */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
	'checkbox',
	'radio',
	'button',
	'submit',
	'reset',
	'file',
	'range',
	'color',
]);

/** Static column classes (Tailwind reads them at build time); one column per visible destination. */
const TAB_COLUMN_CLASSES: Readonly<Record<number, string>> = {
	1: 'grid-cols-1',
	2: 'grid-cols-2',
	3: 'grid-cols-3',
	4: 'grid-cols-4',
	5: 'grid-cols-5',
};

function isTextEntryElement(target: EventTarget | null): boolean {
	if (target instanceof HTMLTextAreaElement) return true;
	if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
	return target instanceof HTMLElement && target.isContentEditable;
}

/**
 * A software keyboard opens only for a focus the person caused. Programmatic focus outside a
 * gesture (the Request Bar's autofocus on mount) raises no keyboard, so it must not hide the tabs.
 */
function focusFollowsUserGesture(): boolean {
	// Browsers without User Activation v2 fall back to treating every text-entry focus as a gesture.
	return 'userActivation' in navigator ? navigator.userActivation.isActive : true;
}

const keyboardListeners = new Set<() => void>();
let softwareKeyboardOpen = false;
let stopKeyboardTracking: (() => void) | undefined;

function trackSoftwareKeyboard(): () => void {
	// Absent (not null) where Visual Viewport is unsupported, whatever lib.dom says.
	const visualViewport = 'visualViewport' in window ? window.visualViewport : null;
	let textEntryFocused = isTextEntryElement(document.activeElement) && focusFollowsUserGesture();
	let viewportShrunk = false;
	let pointerActive = false;
	let blurPending = false;
	let restoreFrame: number | undefined;

	const publishSnapshot = (): void => {
		const next = textEntryFocused || viewportShrunk;
		if (softwareKeyboardOpen === next) return;
		softwareKeyboardOpen = next;
		for (const listener of keyboardListeners) listener();
	};
	const measureVisualViewport = (): void => {
		viewportShrunk =
			visualViewport !== null &&
			window.innerHeight - visualViewport.height > SOFTWARE_KEYBOARD_VIEWPORT_LOSS_PX;
		publishSnapshot();
	};
	const cancelPendingBlur = (): void => {
		if (restoreFrame !== undefined) window.cancelAnimationFrame(restoreFrame);
		restoreFrame = undefined;
		blurPending = false;
	};
	const handlePointerDown = (): void => {
		pointerActive = true;
	};
	const handlePointerRelease = (): void => {
		pointerActive = false;
		if (!blurPending || restoreFrame !== undefined) return;
		// Restoring the tabs before the click can move its target under the pointer.
		restoreFrame = window.requestAnimationFrame((): void => {
			restoreFrame = undefined;
			if (pointerActive) return;
			blurPending = false;
			if (!isTextEntryElement(document.activeElement)) {
				textEntryFocused = false;
				publishSnapshot();
			}
		});
	};
	const leaveTextEntry = (): void => {
		if (pointerActive) {
			blurPending = true;
			return;
		}
		cancelPendingBlur();
		textEntryFocused = false;
		publishSnapshot();
	};
	const handleFocusIn = (event: FocusEvent): void => {
		// A field removed from the document may never have sent focusout.
		if (!isTextEntryElement(event.target)) {
			leaveTextEntry();
			return;
		}
		cancelPendingBlur();
		textEntryFocused = focusFollowsUserGesture();
		publishSnapshot();
	};
	const handleFocusOut = (event: FocusEvent): void => {
		if (!isTextEntryElement(event.relatedTarget)) leaveTextEntry();
	};

	document.addEventListener('pointerdown', handlePointerDown, true);
	window.addEventListener('pointerup', handlePointerRelease, true);
	window.addEventListener('pointercancel', handlePointerRelease, true);
	document.addEventListener('focusin', handleFocusIn);
	document.addEventListener('focusout', handleFocusOut);
	visualViewport?.addEventListener('resize', measureVisualViewport);
	measureVisualViewport();
	return (): void => {
		cancelPendingBlur();
		document.removeEventListener('pointerdown', handlePointerDown, true);
		window.removeEventListener('pointerup', handlePointerRelease, true);
		window.removeEventListener('pointercancel', handlePointerRelease, true);
		document.removeEventListener('focusin', handleFocusIn);
		document.removeEventListener('focusout', handleFocusOut);
		visualViewport?.removeEventListener('resize', measureVisualViewport);
	};
}

function subscribeSoftwareKeyboardOpen(listener: () => void): () => void {
	keyboardListeners.add(listener);
	if (keyboardListeners.size === 1) stopKeyboardTracking = trackSoftwareKeyboard();
	return (): void => {
		keyboardListeners.delete(listener);
		if (keyboardListeners.size > 0) return;
		stopKeyboardTracking?.();
		stopKeyboardTracking = undefined;
		softwareKeyboardOpen = false;
	};
}

function getSoftwareKeyboardOpenSnapshot(): boolean {
	return softwareKeyboardOpen;
}

function getServerSoftwareKeyboardOpenSnapshot(): boolean {
	return false;
}

/** A user focused a text field or the visual viewport shrank by a keyboard's height. */
export function useSoftwareKeyboardOpen(): boolean {
	return useSyncExternalStore(
		subscribeSoftwareKeyboardOpen,
		getSoftwareKeyboardOpenSnapshot,
		getServerSoftwareKeyboardOpenSnapshot,
	);
}

function PendingCountBadge(props: { readonly label: string }): ReactElement {
	return (
		<span
			data-sb-tab-badge=""
			className="absolute -top-1.5 -right-2.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-warning-border bg-warning-tint px-1 text-xs leading-none font-bold text-warning tabular-nums ring-2 ring-rail"
		>
			{props.label}
		</span>
	);
}

/**
 * Phone bottom tab bar: one equal column per visible destination, an icon-anchored pending badge
 * on Approvals, and hidden while the software keyboard is open so it never rides above it.
 */
export function PhoneBottomTabBar(props: {
	readonly tabItems: readonly ResolvedShellNavItem[];
	/** The waiting approvals as shown (`3`, `3+`); null shows no badge. */
	readonly pendingLabel: string | null;
	readonly responsive: boolean;
	readonly onSelectRoute?: SwitchboardShellProps['onSelectRoute'];
	readonly onPreloadRoute?: SwitchboardShellProps['onPreloadRoute'];
}): ReactElement | null {
	const keyboardOpen = useSoftwareKeyboardOpen();
	if (props.tabItems.length === 0) return null;

	return (
		<nav
			aria-label="Tab navigation"
			data-sb-phone-tab-bar=""
			{...(keyboardOpen ? { 'aria-hidden': true, 'data-keyboard-hidden': 'true' } : {})}
			className={cn(
				'phone-tab-bar-safe-area fixed inset-x-0 bottom-0 z-30 border-t border-border-subtle bg-rail transition duration-200 ease-out',
				props.responsive ? 'sm:hidden' : '',
				keyboardOpen ? 'pointer-events-none translate-y-full opacity-0' : '',
			)}
		>
			<div className={cn('grid', TAB_COLUMN_CLASSES[props.tabItems.length])}>
				{props.tabItems.map((item: ResolvedShellNavItem): ReactElement => {
					const Icon = item.icon;
					const { isActive } = item;
					const itemClass = cn(
						'flex min-w-0 flex-col items-center justify-center gap-1 py-2 text-xs font-medium transition-colors',
						isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
					);
					const content = (
						<>
							<span className="relative inline-flex">
								<Icon className="size-5" aria-hidden="true" />
								{item.kind === 'core' && item.id === 'approvals' && props.pendingLabel !== null ? (
									<PendingCountBadge label={props.pendingLabel} />
								) : null}
							</span>
							<span className="max-w-full truncate">{item.label}</span>
						</>
					);
					if (item.kind !== 'core' || item.href !== undefined) {
						return (
							<a
								key={item.id}
								href={item.href}
								data-sb-extra-nav-item={item.kind === 'core' ? undefined : item.id}
								onClick={(event: MouseEvent<HTMLAnchorElement>): void =>
									handleShellNavClick(event, item, props)
								}
								aria-current={isActive ? 'page' : undefined}
								tabIndex={keyboardOpen ? -1 : undefined}
								className={itemClass}
								{...routePreloadEvents(
									props.onPreloadRoute,
									item.kind === 'core' ? item.id : undefined,
								)}
							>
								{content}
							</a>
						);
					}
					return (
						<button
							key={item.id}
							type="button"
							aria-current={isActive ? 'page' : undefined}
							tabIndex={keyboardOpen ? -1 : undefined}
							onClick={(): void => {
								props.onSelectRoute?.(item.id);
							}}
							className={itemClass}
							{...routePreloadEvents(
								props.onPreloadRoute,
								item.kind === 'core' ? item.id : undefined,
							)}
						>
							{content}
						</button>
					);
				})}
			</div>
		</nav>
	);
}
