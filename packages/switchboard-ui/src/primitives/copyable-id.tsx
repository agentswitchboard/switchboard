import { cn } from 'cn';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { useCallback, useRef, useState, type ReactElement } from 'react';

import { IconTooltip } from '../ui/icon-tooltip';

export type CopyIdState = { readonly kind: 'idle' } | { readonly kind: 'copied' };

export type CopyIdEvent = { readonly type: 'copy-succeeded' } | { readonly type: 'reset' };

const IDLE_COPY_STATE: CopyIdState = { kind: 'idle' };
const COPIED_RESET_DELAY_MS = 1500;
const SHORT_ID_THRESHOLD = 14;
const SHORT_ID_TAIL_LENGTH = 7;

export function transitionCopyIdState(_state: CopyIdState, event: CopyIdEvent): CopyIdState {
	switch (event.type) {
		case 'copy-succeeded':
			return { kind: 'copied' };
		case 'reset':
			return IDLE_COPY_STATE;
		default:
			return event satisfies never;
	}
}

export function formatCopyableShortId(id: string): string {
	return id.length > SHORT_ID_THRESHOLD ? `…${id.slice(-SHORT_ID_TAIL_LENGTH)}` : id;
}

function defaultScheduleReset(onReset: () => void): () => void {
	const timer = window.setTimeout(onReset, COPIED_RESET_DELAY_MS);
	return (): void => {
		window.clearTimeout(timer);
	};
}

async function defaultWriteClipboard(id: string): Promise<void> {
	if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
		throw new Error('Clipboard API unavailable');
	}
	await navigator.clipboard.writeText(id);
}

export interface CopyableIdProps {
	readonly id: string;
	/** Rendered short identifier (defaults to `…${id.slice(-7)}` when `id.length > 14`, else `id`). */
	readonly display?: string | undefined;
	/** Optional prose prefix rendered before the mono ID (e.g. `"Session"`). */
	readonly prefix?: string | undefined;
	/** Accessible noun used in button label `Copy ${label}` (defaults to `"ID"`). */
	readonly label?: string | undefined;
	readonly className?: string | undefined;
	/** Optional clipboard write override (defaults to `navigator.clipboard?.writeText`). */
	readonly onCopy?: ((id: string) => void | Promise<void>) | undefined;
	/** Optional injectable reset scheduler for deterministic unit tests (defaults to 1500ms timer cleaned via React 19 ref callback, zero useEffect!). */
	readonly scheduleReset?: ((onReset: () => void) => () => void) | undefined;
}

export function CopyableId(props: CopyableIdProps): ReactElement {
	const [copyState, setCopyState] = useState<CopyIdState>(IDLE_COPY_STATE);
	const mountedRef = useRef(false);
	const cancelResetRef = useRef<(() => void) | null>(null);
	const label = props.label ?? 'ID';
	const display = props.display ?? formatCopyableShortId(props.id);
	const copied = copyState.kind === 'copied';

	const attachRoot = useCallback((node: HTMLSpanElement | null): (() => void) | undefined => {
		if (node === null) return undefined;
		mountedRef.current = true;
		return (): void => {
			mountedRef.current = false;
			cancelResetRef.current?.();
			cancelResetRef.current = null;
		};
	}, []);

	const handleCopy = (): void => {
		const write = props.onCopy ?? defaultWriteClipboard;
		void Promise.resolve()
			.then(() => write(props.id))
			.then((): void => {
				if (!mountedRef.current) return;
				setCopyState((current) => transitionCopyIdState(current, { type: 'copy-succeeded' }));
				cancelResetRef.current?.();
				const schedule = props.scheduleReset ?? defaultScheduleReset;
				cancelResetRef.current = schedule((): void => {
					if (!mountedRef.current) return;
					cancelResetRef.current = null;
					setCopyState((current) => transitionCopyIdState(current, { type: 'reset' }));
				});
			})
			.catch((): void => undefined);
	};

	return (
		<span
			ref={attachRoot}
			data-slot="copyable-id"
			data-copy-state={copyState.kind}
			className={cn(
				'inline-flex min-w-0 max-w-full items-center gap-1 align-middle',
				props.className,
			)}
		>
			{props.prefix === undefined ? null : <span className="shrink-0">{props.prefix}</span>}
			<IconTooltip label={props.id} side="top">
				<span
					tabIndex={0}
					className="min-w-0 rounded-xs font-mono text-xs break-all outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{display}
				</span>
			</IconTooltip>
			<IconTooltip label={copied ? 'Copied' : `Copy ${label}`} side="top">
				<button
					type="button"
					data-slot="copyable-id-button"
					aria-label={copied ? `${label} copied` : `Copy ${label}`}
					onClick={handleCopy}
					className="sb-phone-hitbox inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-faint-foreground transition-colors outline-none hover:bg-wb-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					{copied ? (
						<CheckIcon className="size-shortcut-icon text-positive" aria-hidden="true" />
					) : (
						<CopyIcon className="size-shortcut-icon" aria-hidden="true" />
					)}
				</button>
			</IconTooltip>
		</span>
	);
}
