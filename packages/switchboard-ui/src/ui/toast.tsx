import { cn } from 'cn';
import { AlertCircleIcon, CheckCircle2Icon, InfoIcon, XIcon } from 'lucide-react';
import {
	useCallback,
	useRef,
	useSyncExternalStore,
	type FocusEvent,
	type ReactElement,
} from 'react';

import { Button } from './button';

export type ToastTone = 'info' | 'positive' | 'destructive';

export interface ToastAction {
	readonly label: string;
	readonly onClick: () => void;
}

export interface ToastOptions {
	readonly durationMs?: number | undefined;
	readonly action?: ToastAction | undefined;
}

export interface ToastItem {
	readonly id: string;
	readonly tone: ToastTone;
	readonly message: string;
	readonly action?: ToastAction | undefined;
}

interface ToastTimerState {
	timer: ReturnType<typeof setTimeout> | null;
	startedAtMs: number;
	remainingMs: number;
	hovered: boolean;
	focused: boolean;
}

const DEFAULT_TOAST_DURATION_MS = 4000;
const ACTIONABLE_TOAST_DURATION_MS = 6000;
const MAX_VISIBLE_TOASTS = 5;

let nextToastSequence = 0;
let toasts: readonly ToastItem[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ToastTimerState>();

function emit(): void {
	for (const listener of listeners) {
		listener();
	}
}

function clearTimerEntry(id: string): void {
	const state = timers.get(id);
	if (state !== undefined) {
		if (state.timer !== null) {
			clearTimeout(state.timer);
		}
		timers.delete(id);
	}
}

function scheduleToastTimer(id: string, state: ToastTimerState): void {
	if (state.timer !== null || state.hovered || state.focused) {
		return;
	}
	if (state.remainingMs <= 0) {
		dismissToast(id);
		return;
	}
	state.startedAtMs = Date.now();
	state.timer = setTimeout(() => {
		dismissToast(id);
	}, state.remainingMs);
}

function pauseToastTimer(id: string, reason: 'hover' | 'focus'): void {
	const state = timers.get(id);
	if (state === undefined) {
		return;
	}
	if (reason === 'hover') {
		state.hovered = true;
	} else {
		state.focused = true;
	}
	if (state.timer !== null) {
		clearTimeout(state.timer);
		state.timer = null;
		const elapsedMs = Math.max(0, Date.now() - state.startedAtMs);
		state.remainingMs = Math.max(0, state.remainingMs - elapsedMs);
	}
}

function resumeToastTimer(id: string, reason: 'hover' | 'focus'): void {
	const state = timers.get(id);
	if (state === undefined) {
		return;
	}
	if (reason === 'hover') {
		state.hovered = false;
	} else {
		state.focused = false;
	}
	scheduleToastTimer(id, state);
}

export function dismissToast(id: string): void {
	clearTimerEntry(id);
	const next = toasts.filter((item) => item.id !== id);
	if (next.length !== toasts.length) {
		toasts = next;
		emit();
	}
}

function clearToastTimers(): void {
	for (const state of timers.values()) {
		if (state.timer !== null) {
			clearTimeout(state.timer);
		}
	}
	timers.clear();
}

export function clearToasts(): void {
	clearToastTimers();
	if (toasts.length > 0) {
		toasts = [];
		emit();
	}
}

function pushToast(message: string, tone: ToastTone, options?: ToastOptions): string {
	const id = `sb-toast-${String(++nextToastSequence)}`;
	const retainedStart = Math.max(0, toasts.length - (MAX_VISIBLE_TOASTS - 1));
	for (const evicted of toasts.slice(0, retainedStart)) {
		clearTimerEntry(evicted.id);
	}
	const item: ToastItem =
		options?.action !== undefined
			? { id, tone, message, action: options.action }
			: { id, tone, message };
	toasts = [...toasts.slice(retainedStart), item];
	emit();

	const durationMs =
		options?.durationMs ??
		(options?.action !== undefined ? ACTIONABLE_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS);
	if (durationMs > 0) {
		const timerState: ToastTimerState = {
			timer: null,
			startedAtMs: Date.now(),
			remainingMs: durationMs,
			hovered: false,
			focused: false,
		};
		timers.set(id, timerState);
		scheduleToastTimer(id, timerState);
	}
	return id;
}

export interface ToastApi {
	(message: string, options?: ToastOptions): string;
	readonly success: (message: string, options?: ToastOptions) => string;
	readonly error: (message: string, options?: ToastOptions) => string;
	readonly info: (message: string, options?: ToastOptions) => string;
	readonly dismiss: (id: string) => void;
	readonly clear: () => void;
}

export const toast: ToastApi = Object.assign(
	(message: string, options?: ToastOptions): string => pushToast(message, 'info', options),
	{
		success: (message: string, options?: ToastOptions): string =>
			pushToast(message, 'positive', options),
		error: (message: string, options?: ToastOptions): string =>
			pushToast(message, 'destructive', options),
		info: (message: string, options?: ToastOptions): string => pushToast(message, 'info', options),
		dismiss: dismissToast,
		clear: clearToasts,
	},
);

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return (): void => {
		listeners.delete(listener);
	};
}

function getSnapshot(): readonly ToastItem[] {
	return toasts;
}

const emptySnapshot: readonly ToastItem[] = [];

export function useToast(): {
	readonly items: readonly ToastItem[];
	readonly toast: ToastApi;
	readonly dismiss: (id: string) => void;
} {
	const items = useSyncExternalStore(subscribe, getSnapshot, () => emptySnapshot);
	return { items, toast, dismiss: dismissToast };
}

function handleToastBlur(id: string, event: FocusEvent<HTMLDivElement>): void {
	if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
		resumeToastTimer(id, 'focus');
	}
}

function findRemainingToastButton(
	region: HTMLElement | null,
	dismissingToast: Element | null,
): HTMLElement | null {
	if (region === null) {
		return null;
	}
	const buttons = region.querySelectorAll<HTMLElement>('button:not([disabled])');
	for (const button of buttons) {
		if (dismissingToast === null || !dismissingToast.contains(button)) {
			return button;
		}
	}
	return null;
}

function tryFocusElement(candidate: HTMLElement | null): boolean {
	if (candidate === null || !candidate.isConnected) {
		return false;
	}
	candidate.focus();
	return document.activeElement === candidate;
}

function restoreFocusBeforeDismiss(
	triggerButton: HTMLButtonElement,
	region: HTMLElement | null,
	previousFocus: HTMLElement | null,
): void {
	if (document.activeElement !== triggerButton) {
		return;
	}
	const dismissingToast = triggerButton.closest('[data-slot="toast-item"]');
	const nextToastButton = findRemainingToastButton(region, dismissingToast);
	if (tryFocusElement(nextToastButton)) {
		return;
	}
	if (
		previousFocus !== null &&
		(region === null || !region.contains(previousFocus)) &&
		tryFocusElement(previousFocus)
	) {
		return;
	}
	tryFocusElement(region);
}

/**
 * Pure Tailwind accessible toast region with zero runtime `<style>` injection
 * (safe under strict `style-src 'self'` CSP).
 */
export function ToastRegion(): ReactElement {
	const { items, dismiss } = useToast();
	const regionRef = useRef<HTMLElement | null>(null);
	const previousFocusRef = useRef<HTMLElement | null>(null);

	const regionRefCallback = useCallback((node: HTMLElement | null): (() => void) | undefined => {
		if (node === null) return undefined;
		regionRef.current = node;
		const handleDocumentFocusIn = (event: globalThis.FocusEvent): void => {
			if (event.target instanceof HTMLElement && !node.contains(event.target)) {
				previousFocusRef.current = event.target;
			}
		};
		document.addEventListener('focusin', handleDocumentFocusIn);
		return (): void => {
			document.removeEventListener('focusin', handleDocumentFocusIn);
			clearToastTimers();
			if (regionRef.current === node) regionRef.current = null;
		};
	}, []);

	const handleRegionFocus = (event: FocusEvent<HTMLElement>): void => {
		if (
			event.relatedTarget instanceof HTMLElement &&
			!event.currentTarget.contains(event.relatedTarget)
		) {
			previousFocusRef.current = event.relatedTarget;
		}
	};

	return (
		<section
			ref={regionRefCallback}
			tabIndex={-1}
			aria-label="Notifications"
			aria-live="polite"
			data-slot="toast-region"
			onFocus={handleRegionFocus}
			className="pointer-events-none fixed inset-x-3 sb-phone-above-tab-bar z-50 flex flex-col gap-2 outline-none sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-full sm:max-w-sm"
		>
			{items.map((item) => (
				<div
					key={item.id}
					role={item.tone === 'destructive' ? 'alert' : 'status'}
					data-slot="toast-item"
					onMouseEnter={(): void => {
						pauseToastTimer(item.id, 'hover');
					}}
					onMouseLeave={(): void => {
						resumeToastTimer(item.id, 'hover');
					}}
					onFocus={(): void => {
						pauseToastTimer(item.id, 'focus');
					}}
					onBlur={(event): void => {
						handleToastBlur(item.id, event);
					}}
					className={cn(
						'pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm shadow-xl',
						item.tone === 'positive'
							? 'border-positive-border bg-elevated text-foreground'
							: item.tone === 'destructive'
								? 'border-destructive-border bg-elevated text-foreground'
								: 'border-border-strong bg-elevated text-foreground',
					)}
				>
					{item.tone === 'positive' ? (
						<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-positive" aria-hidden="true" />
					) : item.tone === 'destructive' ? (
						<AlertCircleIcon
							className="mt-0.5 size-4 shrink-0 text-destructive"
							aria-hidden="true"
						/>
					) : (
						<InfoIcon className="mt-0.5 size-4 shrink-0 text-primary-text" aria-hidden="true" />
					)}
					<span className="min-w-0 flex-1 text-xs leading-relaxed text-foreground">
						{item.message}
					</span>
					<div className="flex shrink-0 items-center gap-1.5">
						{item.action !== undefined ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								onClick={(event): void => {
									const actionButton = event.currentTarget;
									item.action?.onClick();
									restoreFocusBeforeDismiss(
										actionButton,
										regionRef.current,
										previousFocusRef.current,
									);
									dismiss(item.id);
								}}
							>
								{item.action.label}
							</Button>
						) : null}
						<button
							type="button"
							aria-label="Dismiss notification"
							onClick={(event): void => {
								const dismissButton = event.currentTarget;
								restoreFocusBeforeDismiss(
									dismissButton,
									regionRef.current,
									previousFocusRef.current,
								);
								dismiss(item.id);
							}}
							className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-3.5" aria-hidden="true" />
						</button>
					</div>
				</div>
			))}
		</section>
	);
}
