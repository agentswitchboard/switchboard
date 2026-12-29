import { cn } from 'cn';
import { AlertTriangleIcon } from 'lucide-react';
import { useCallback, useRef, useState, type ReactElement, type ReactNode } from 'react';

import { Alert, AlertTitle, AlertDescription } from './alert';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from './alert-dialog';

export interface DestructiveConfirmDialogMetadataRow {
	readonly label: string;
	readonly value: string;
	readonly mono?: boolean;
}

export interface DestructiveConfirmDialogTarget {
	readonly label: string;
	readonly subtitle?: string;
	readonly metadata?: readonly DestructiveConfirmDialogMetadataRow[];
}

export type DestructiveConfirmDialogBlockedNotice =
	| string
	| { readonly title: string; readonly description: string };

export interface DestructiveConfirmDialogProps {
	readonly open: boolean;
	readonly openGuardMs?: number | undefined;
	readonly onOpenChange: (open: boolean) => void;
	readonly severity?: 'destructive' | 'warning' | undefined;
	readonly title: string;
	readonly summary: string;
	readonly target?: DestructiveConfirmDialogTarget | undefined;
	readonly consequences: readonly [string, ...string[]];
	readonly reversibility: string;
	readonly escalationWarning?: string | undefined;
	readonly onCancel?: () => void;
	readonly blockedNotice?: DestructiveConfirmDialogBlockedNotice | undefined;
	readonly details?: ReactNode;
	readonly confirmLabel: string;
	readonly confirmIcon: ReactNode;
	readonly cancelLabel?: string;
	readonly disabled?: boolean;
	readonly onConfirm: () => void;
}

function DestructiveConfirmActionButton(
	props: DestructiveConfirmDialogProps & { readonly openedAt: number },
): ReactElement {
	const consumedRef = useRef(false);
	const { open, openedAt, openGuardMs = 150 } = props;
	const [openGuardReady, setOpenGuardReady] = useState(openGuardMs === 0);
	const guardRef = useCallback(
		(button: HTMLButtonElement | null): (() => void) | undefined => {
			if (!button || !open || openGuardReady) return undefined;
			// Ref cleanup can run during a single opening. Keep the original deadline.
			const remaining = Math.max(0, Math.ceil(openedAt + openGuardMs - performance.now()));
			const timer = window.setTimeout(() => setOpenGuardReady(true), remaining);
			return (): void => window.clearTimeout(timer);
		},
		[open, openedAt, openGuardMs, openGuardReady],
	);
	const disabled = props.disabled === true || !openGuardReady;
	const blocked = props.blockedNotice !== undefined;
	return (
		<AlertDialogAction
			ref={guardRef}
			type="button"
			variant={props.severity === 'warning' ? 'warning-solid' : 'destructive-solid'}
			disabled={disabled || blocked || !props.open}
			onClick={(): void => {
				if (disabled || blocked || !props.open || consumedRef.current) return;
				consumedRef.current = true;
				props.onOpenChange(false);
				props.onConfirm();
			}}
		>
			{props.confirmIcon}
			<span>{props.confirmLabel}</span>
		</AlertDialogAction>
	);
}

export function DestructiveConfirmDialog(props: DestructiveConfirmDialogProps): ReactElement {
	const cancelButtonRef = useRef<HTMLButtonElement>(null);
	const [openState, setOpenState] = useState(() => ({
		open: props.open,
		openedAt: props.open ? performance.now() : 0,
		generation: props.open ? 1 : 0,
	}));
	// A rejected close must not rearm an action. Only a new opening gets a fresh button.
	if (props.open !== openState.open) {
		setOpenState((previous) => ({
			open: props.open,
			openedAt: props.open ? performance.now() : 0,
			generation: props.open ? previous.generation + 1 : previous.generation,
		}));
	}
	const { target } = props;
	return (
		<AlertDialog
			open={props.open}
			onOpenChange={(nextOpen: boolean): void => {
				if (!nextOpen) props.onCancel?.();
				props.onOpenChange(nextOpen);
			}}
		>
			<AlertDialogContent initialFocus={cancelButtonRef}>
				<div className="flex max-h-96 min-w-0 flex-col gap-3 overflow-y-auto text-sm wrap-anywhere">
					<AlertDialogHeader>
						<AlertDialogTitle tone={props.severity ?? 'destructive'}>
							{props.title}
						</AlertDialogTitle>
						<AlertDialogDescription>{props.summary}</AlertDialogDescription>
					</AlertDialogHeader>
					{target === undefined ? null : (
						<div className="rounded-lg border border-border-subtle bg-input px-3.5 py-2.5">
							<p className="font-semibold whitespace-pre-wrap">{target.label}</p>
							{target.subtitle === undefined ? null : (
								<p className="text-muted-foreground">{target.subtitle}</p>
							)}
							{target.metadata === undefined ? null : (
								<dl className="mt-2 flex flex-col gap-1 text-xs">
									{target.metadata.map((row: DestructiveConfirmDialogMetadataRow): ReactElement => (
										<div key={row.label} className="flex flex-wrap justify-between gap-1">
											<dt className="text-muted-foreground">{row.label}</dt>
											<dd className={cn('whitespace-pre-wrap', row.mono === true && 'font-mono')}>
												{row.value}
											</dd>
										</div>
									))}
								</dl>
							)}
						</div>
					)}
					<div>
						<p className="font-semibold">What happens</p>
						<ul data-slot="confirm-consequences" className="mt-1 list-disc pl-5">
							{props.consequences.map((item: string): ReactElement => (
								<li key={item}>{item}</li>
							))}
						</ul>
					</div>
					<p data-slot="confirm-reversibility" className="text-muted-foreground">
						{props.reversibility}
					</p>
					{props.details === undefined ? null : (
						<div data-slot="confirm-details" className="flex flex-col gap-3">
							{props.details}
						</div>
					)}
					{props.escalationWarning === undefined ? null : (
						<Alert variant="warning">{props.escalationWarning}</Alert>
					)}
					{props.blockedNotice === undefined ? null : typeof props.blockedNotice === 'object' ? (
						<Alert variant="destructive">
							<AlertTriangleIcon
								className="mt-0.5 size-4 shrink-0 text-destructive"
								aria-hidden="true"
							/>
							<div>
								<AlertTitle>{props.blockedNotice.title}</AlertTitle>
								<AlertDescription>{props.blockedNotice.description}</AlertDescription>
							</div>
						</Alert>
					) : (
						<Alert variant="destructive">{props.blockedNotice}</Alert>
					)}
				</div>
				<AlertDialogFooter>
					<AlertDialogCancel ref={cancelButtonRef}>
						{props.cancelLabel ?? 'Cancel'}
					</AlertDialogCancel>
					<DestructiveConfirmActionButton
						key={openState.generation}
						openedAt={openState.openedAt}
						{...props}
					/>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
