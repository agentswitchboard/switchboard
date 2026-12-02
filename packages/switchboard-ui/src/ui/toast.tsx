import { cn } from 'cn';
import { AlertCircleIcon, CheckCircle2Icon, InfoIcon, XIcon } from 'lucide-react';
import { useEffect, useSyncExternalStore, type ReactElement } from 'react';

export type ToastTone = 'info' | 'positive' | 'destructive';

export interface ToastItem {
	readonly id: string;
	readonly tone: ToastTone;
	readonly message: string;
}

const DEFAULT_TOAST_DURATION_MS = 4000;

let nextToastSequence = 0;
let toasts: readonly ToastItem[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function emit(): void {
	for (const listener of listeners) {
		listener();
	}
}

export function dismissToast(id: string): void {
	const timer = timers.get(id);
	if (timer !== undefined) {
		clearTimeout(timer);
		timers.delete(id);
	}
	const next = toasts.filter((item) => item.id !== id);
	if (next.length !== toasts.length) {
		toasts = next;
		emit();
	}
}

export function clearToasts(): void {
	for (const timer of timers.values()) {
		clearTimeout(timer);
	}
	timers.clear();
	if (toasts.length > 0) {
		toasts = [];
		emit();
	}
}

function pushToast(
	message: string,
	tone: ToastTone,
	durationMs: number = DEFAULT_TOAST_DURATION_MS,
): string {
	const id = `sb-toast-${String(++nextToastSequence)}`;
	toasts = [...toasts.slice(-4), { id, tone, message }];
	emit();
	if (durationMs > 0) {
		timers.set(
			id,
			setTimeout(() => {
				dismissToast(id);
			}, durationMs),
		);
	}
	return id;
}

export interface ToastApi {
	(message: string): string;
	readonly success: (message: string) => string;
	readonly error: (message: string) => string;
	readonly info: (message: string) => string;
	readonly dismiss: (id: string) => void;
	readonly clear: () => void;
}

function createToastApi(): ToastApi {
	const fn = (message: string): string => pushToast(message, 'info');
	return Object.assign(fn, {
		success: (message: string): string => pushToast(message, 'positive'),
		error: (message: string): string => pushToast(message, 'destructive'),
		info: (message: string): string => pushToast(message, 'info'),
		dismiss: dismissToast,
		clear: clearToasts,
	});
}

export const toast: ToastApi = createToastApi();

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

/**
 * Pure Tailwind accessible toast region with zero runtime `<style>` injection
 * (safe under strict `style-src 'self'` CSP).
 */
export function ToastRegion(): ReactElement {
	const { items, dismiss } = useToast();

	useEffect(
		() => (): void => {
			for (const timer of timers.values()) {
				clearTimeout(timer);
			}
			timers.clear();
		},
		[],
	);

	return (
		<section
			aria-label="Notifications"
			aria-live="polite"
			data-slot="toast-region"
			className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2"
		>
			{items.map((item) => (
				<div
					key={item.id}
					role={item.tone === 'destructive' ? 'alert' : 'status'}
					data-slot="toast-item"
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
					<button
						type="button"
						aria-label="Dismiss notification"
						onClick={(): void => {
							dismiss(item.id);
						}}
						className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-3.5" aria-hidden="true" />
					</button>
				</div>
			))}
		</section>
	);
}
