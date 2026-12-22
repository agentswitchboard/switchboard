import {
	CeremonyFrame,
	CeremonyHeader,
	CeremonyMark,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@agent-collaboration/switchboard-ui/ui/alert-dialog';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { OtpInput } from '@agent-collaboration/switchboard-ui/ui/otp-input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { AlertCircleIcon, FingerprintIcon, KeyRoundIcon, ShieldCheckIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { SetupSteps, type SetupStepItem } from './setup-steps';

export type StepUpPendingMethod = 'passkey' | 'app' | 'recovery' | null;

/** The one confirmation method the form shows at a time. */
export type StepUpMethodView = Exclude<StepUpPendingMethod, null>;

/**
 * How the notice above the method reads: `warning` for a fallback the person can simply move past
 * (a passkey that did not complete), `destructive` for a refusal to fix (a code not accepted).
 */
export type StepUpNoticeTone = 'warning' | 'destructive';

export interface StepUpConfirmationFormProps {
	readonly heading?: string;
	readonly description?: string;
	readonly pendingMethod?: StepUpPendingMethod;
	readonly errorMessage?: string | null;
	/** Defaults to destructive. Callers use warning for a passkey fallback. */
	readonly noticeTone?: StepUpNoticeTone;
	readonly passkeyOnly?: boolean;
	readonly securityHref?: string;
	readonly securityLinkLabel?: string;
	readonly noPasskeyMessage?: string;
	readonly showPasskeyOption?: boolean;
	readonly showCancel?: boolean;
	/**
	 * Inside a dialog whose header already names the confirmation: no card frame and no heading of
	 * its own (the dialog's title carries `step-up-heading`).
	 */
	readonly embedded?: boolean;
	/**
	 * The framed card's surface when not embedded: `card` (the default) on the page canvas,
	 * `recessed` when nested inside another card's surface.
	 */
	readonly surface?: 'card' | 'recessed';
	/** The method shown, when the caller owns it (for example to switch away from a failed passkey). */
	readonly activeMethod?: StepUpMethodView;
	readonly onActiveMethodChange?: (method: StepUpMethodView) => void;
	readonly onConfirmPasskey?: () => void;
	readonly onConfirmAppCode: (code: string) => void;
	readonly onConfirmRecoveryCode: (code: string) => void;
	readonly onCancel?: () => void;
}

const stepUpHeadingId = 'step-up-heading';
const defaultFormDescription = 'Confirm with a recent security factor before continuing.';

interface MethodLink {
	readonly label: string;
	readonly method: StepUpMethodView;
}

export const STEP_UP_METHOD_PRESENTATION = {
	passkey: { label: 'Confirm with passkey', linkLabel: 'Passkey', Icon: FingerprintIcon },
	app: { label: 'Confirm app', linkLabel: '6-digit code', Icon: ShieldCheckIcon },
	recovery: { label: 'Use recovery code', linkLabel: 'Recovery code', Icon: KeyRoundIcon },
} satisfies Readonly<
	Record<StepUpMethodView, { label: string; linkLabel: string; Icon: typeof FingerprintIcon }>
>;
function StepUpMethodIcon(props: {
	readonly method: StepUpMethodView;
	readonly className: string;
}): ReactElement {
	const { Icon } = STEP_UP_METHOD_PRESENTATION[props.method];
	return <Icon className={props.className} aria-hidden="true" />;
}
export const STEP_UP_NOTICE_PRESENTATION = {
	warning: {
		containerClass:
			'flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs leading-snug text-foreground',
		iconClass: 'size-4 shrink-0 text-warning',
		Icon: AlertCircleIcon,
	},
	destructive: {
		containerClass:
			'flex items-center gap-2.5 rounded-lg border border-destructive-border bg-destructive-tint px-3.5 py-2.5 text-xs leading-snug text-foreground',
		iconClass: 'size-4 shrink-0 text-destructive',
		Icon: AlertCircleIcon,
	},
} satisfies Readonly<
	Record<
		StepUpNoticeTone,
		{ containerClass: string; iconClass: string; Icon: typeof AlertCircleIcon }
	>
>;

function resolveNoticeTone(tone: StepUpNoticeTone | undefined): StepUpNoticeTone {
	return tone ?? 'destructive';
}

/**
 * Unified presentational step-up confirmation form, disclosed one method at a time: a passkey
 * first where offered, then a 6-digit app code, then a recovery code, each a quiet link away.
 * Replaces both `ConfirmSecondFactorStep` and `TwoFactorChallenge`.
 */
export function StepUpConfirmationForm(props: StepUpConfirmationFormProps): ReactElement {
	const [appCode, setAppCode] = useState('');
	const [recoveryCode, setRecoveryCode] = useState('');
	const busy = props.pendingMethod !== undefined && props.pendingMethod !== null;
	const showPasskey = props.showPasskeyOption !== false && props.onConfirmPasskey !== undefined;
	const [uncontrolledMethod, setUncontrolledMethod] = useState<StepUpMethodView>(
		showPasskey ? 'passkey' : 'app',
	);
	const requestedMethod = props.activeMethod ?? uncontrolledMethod;
	// A passkey is only ever shown while one is offered.
	const method: StepUpMethodView = props.passkeyOnly
		? 'passkey'
		: requestedMethod === 'passkey' && !showPasskey
			? 'app'
			: requestedMethod;
	const embedded = props.embedded === true;
	const errorMessage = props.errorMessage ?? '';
	const noticeTone = resolveNoticeTone(props.noticeTone);
	const notice = STEP_UP_NOTICE_PRESENTATION[noticeTone];
	const showCancel = props.showCancel !== false && props.onCancel !== undefined;

	const selectMethod = (next: StepUpMethodView): void => {
		if (props.activeMethod === undefined) setUncontrolledMethod(next);
		props.onActiveMethodChange?.(next);
	};
	// Short labels, so the method switches and Cancel always fit one footer row, even on a phone.
	const passkeyAgain: readonly MethodLink[] = showPasskey
		? [{ label: STEP_UP_METHOD_PRESENTATION.passkey.linkLabel, method: 'passkey' }]
		: [];
	const methodLinks: readonly MethodLink[] = props.passkeyOnly
		? []
		: method === 'passkey'
			? [{ label: 'Use ' + STEP_UP_METHOD_PRESENTATION.app.linkLabel, method: 'app' }]
			: method === 'app'
				? [
						{ label: STEP_UP_METHOD_PRESENTATION.recovery.linkLabel, method: 'recovery' },
						...passkeyAgain,
					]
				: [{ label: STEP_UP_METHOD_PRESENTATION.app.linkLabel, method: 'app' }, ...passkeyAgain];

	return (
		<section
			id="step-up"
			aria-labelledby={stepUpHeadingId}
			aria-busy={busy}
			data-sb-step-up-method={method}
			data-sb-step-up-surface={embedded ? 'embedded' : (props.surface ?? 'card')}
			className={
				embedded
					? 'flex w-full flex-col gap-4'
					: props.surface === 'recessed'
						? 'mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-border-strong bg-input px-2.5 py-5 sm:p-5'
						: 'mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-border-strong bg-card px-2.5 py-5 shadow-sm sm:p-6'
			}
		>
			{embedded ? null : (
				// The ceremony header's anatomy: a rounded method tile beside the heading.
				<div className="flex items-start gap-3">
					<span
						className={
							props.surface === 'recessed'
								? 'grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-card text-primary-text'
								: 'grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-input text-primary-text'
						}
					>
						<StepUpMethodIcon method={method} className="size-5" />
					</span>
					<div className="flex min-w-0 flex-col gap-1 pt-0.5">
						<h2
							id={stepUpHeadingId}
							className="text-base leading-tight font-semibold tracking-tight text-foreground"
						>
							{props.heading ?? "Confirm it's you"}
						</h2>
						<p className="text-xs leading-snug text-muted-foreground">
							{props.description ?? defaultFormDescription}
						</p>
					</div>
				</div>
			)}

			{errorMessage.length > 0 ? (
				// A calm one-line notice: neutral with an amber icon for a fallback, tinted red for a refusal.
				<p
					id="step-up-error"
					role="alert"
					data-slot="field-error"
					data-sb-notice-tone={noticeTone}
					className={notice.containerClass}
				>
					<notice.Icon className={notice.iconClass} aria-hidden="true" />
					<span>{errorMessage}</span>
				</p>
			) : null}

			{/* Keyed by method, so each switch enters with the shared step-up transition. */}
			<div key={method} className="sb-step-up-enter">
				{props.passkeyOnly && !showPasskey ? (
					<Alert variant="warning">
						<AlertDescription>
							{props.noPasskeyMessage ?? 'A passkey is required.'}{' '}
							{props.securityHref ? (
								<a className="font-medium underline" href={props.securityHref}>
									{props.securityLinkLabel ?? 'Open Security'}
								</a>
							) : null}
						</AlertDescription>
					</Alert>
				) : method === 'passkey' ? (
					<Button
						type="button"
						id="step-up-passkey"
						size="lg"
						className="w-full"
						disabled={busy}
						onClick={props.onConfirmPasskey}
					>
						{props.pendingMethod === 'passkey' ? (
							<Spinner />
						) : (
							<StepUpMethodIcon method="passkey" className="size-4" />
						)}
						<span>
							{props.pendingMethod === 'passkey'
								? 'Confirming…'
								: STEP_UP_METHOD_PRESENTATION.passkey.label}
						</span>
					</Button>
				) : null}

				{method === 'app' ? (
					<form
						id="step-up-app"
						className="flex flex-col gap-4"
						onSubmit={(event): void => {
							event.preventDefault();
							const raw = new FormData(event.currentTarget).get('code');
							const submitted =
								typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : appCode;
							props.onConfirmAppCode(submitted);
						}}
					>
						<div className="flex flex-col items-center gap-1.5">
							<label
								htmlFor="step-up-app-code"
								className="text-xs font-medium text-muted-foreground"
							>
								App code
							</label>
							<OtpInput
								id="step-up-app-code"
								name="code"
								value={appCode}
								disabled={busy}
								autoFocus
								ariaLabel="App code"
								onChange={setAppCode}
								onComplete={(completed): void => {
									if (!busy) {
										props.onConfirmAppCode(completed);
									}
								}}
							/>
						</div>
						<Button type="submit" size="lg" className="w-full" disabled={busy}>
							{props.pendingMethod === 'app' ? (
								<Spinner />
							) : (
								<StepUpMethodIcon method="app" className="size-4" />
							)}
							<span>
								{props.pendingMethod === 'app'
									? 'Confirming…'
									: STEP_UP_METHOD_PRESENTATION.app.label}
							</span>
						</Button>
					</form>
				) : null}

				{method === 'recovery' ? (
					<form
						id="step-up-recovery"
						className="flex flex-col gap-4"
						onSubmit={(event): void => {
							event.preventDefault();
							const raw = new FormData(event.currentTarget).get('code');
							const submitted =
								typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : recoveryCode.trim();
							props.onConfirmRecoveryCode(submitted);
						}}
					>
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="step-up-recovery-code"
								className="text-xs font-medium text-muted-foreground"
							>
								Recovery code
							</label>
							<Input
								id="step-up-recovery-code"
								name="code"
								autoComplete="off"
								typography="mono"
								placeholder="Saved recovery code"
								value={recoveryCode}
								disabled={busy}
								autoFocus
								onChange={(event): void => {
									setRecoveryCode(event.target.value);
								}}
								required
							/>
						</div>
						<Button type="submit" size="lg" className="w-full" disabled={busy}>
							{props.pendingMethod === 'recovery' ? (
								<Spinner />
							) : (
								<StepUpMethodIcon method="recovery" className="size-4" />
							)}
							<span>
								{props.pendingMethod === 'recovery'
									? 'Confirming…'
									: STEP_UP_METHOD_PRESENTATION.recovery.label}
							</span>
						</Button>
					</form>
				) : null}
			</div>

			{/* One hairline footer: the other methods on the left, Cancel on the right. */}
			{methodLinks.length > 0 || showCancel ? (
				<div
					data-sb-step-up-footer=""
					className="flex items-center justify-between gap-2 border-t border-border-subtle pt-3.5"
				>
					<div className="flex flex-wrap items-center gap-2">
						{methodLinks.map((link) => (
							<Button
								key={link.method}
								type="button"
								variant="outline"
								size="sm"
								data-sb-step-up-switch={link.method}
								disabled={busy}
								onClick={(): void => {
									selectMethod(link.method);
								}}
							>
								<StepUpMethodIcon method={link.method} className="size-3.5 text-muted-foreground" />
								<span>{link.label}</span>
							</Button>
						))}
					</div>
					{showCancel ? (
						<Button
							type="button"
							id="step-up-cancel"
							variant="ghost-faint"
							size="sm"
							disabled={busy}
							onClick={props.onCancel}
						>
							Cancel
						</Button>
					) : null}
				</div>
			) : null}
		</section>
	);
}

export interface StepUpConfirmationDialogProps extends Omit<
	StepUpConfirmationFormProps,
	'embedded' | 'surface'
> {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}

/**
 * The step-up form in a centered dialog with the sign-in ceremony's anatomy: one ceremony mark (the
 * brand icon with the current method's icon as its corner badge) beside the heading. Escape and Cancel dismiss
 * it as a cancel. A press on the backdrop does not: this is an alert dialog (Base UI disables
 * pointer dismissal for one), so a stray click outside never throws away a half-typed code. While
 * a confirmation is in flight Escape and Cancel do nothing either, so that confirmation is never
 * orphaned.
 */
export function StepUpConfirmationDialog(props: StepUpConfirmationDialogProps): ReactElement {
	const { open, onOpenChange, ...formProps } = props;
	const busy = formProps.pendingMethod !== undefined && formProps.pendingMethod !== null;
	const showPasskey =
		formProps.showPasskeyOption !== false && formProps.onConfirmPasskey !== undefined;
	// The dialog owns the method when its caller does not, so the mark's badge follows each switch.
	const [uncontrolledMethod, setUncontrolledMethod] = useState<StepUpMethodView>(
		showPasskey ? 'passkey' : 'app',
	);
	const requestedMethod = formProps.activeMethod ?? uncontrolledMethod;
	const dialogMethod: StepUpMethodView = formProps.passkeyOnly
		? 'passkey'
		: requestedMethod === 'passkey' && !showPasskey
			? 'app'
			: requestedMethod;
	const dismiss = (): void => {
		formProps.onCancel?.();
		onOpenChange(false);
	};
	return (
		<AlertDialog
			open={open}
			onOpenChange={(nextOpen): void => {
				if (nextOpen) {
					onOpenChange(true);
					return;
				}
				if (!busy) dismiss();
			}}
		>
			<AlertDialogContent data-sb-step-up-dialog="">
				<AlertDialogHeader>
					<div className="flex items-start gap-3.5">
						<CeremonyMark badge={<StepUpMethodIcon method={dialogMethod} className="size-5" />} />
						<div className="flex min-w-0 flex-col gap-1 pt-0.5">
							<AlertDialogTitle id={stepUpHeadingId} tone="ceremony">
								{formProps.heading ?? "Confirm it's you"}
							</AlertDialogTitle>
							<AlertDialogDescription>
								{formProps.description ?? defaultFormDescription}
							</AlertDialogDescription>
						</div>
					</div>
				</AlertDialogHeader>
				<StepUpConfirmationForm
					{...formProps}
					embedded
					activeMethod={dialogMethod}
					onActiveMethodChange={(method): void => {
						if (formProps.activeMethod === undefined) setUncontrolledMethod(method);
						formProps.onActiveMethodChange?.(method);
					}}
					onCancel={dismiss}
				/>
			</AlertDialogContent>
		</AlertDialog>
	);
}

export interface StepUpConfirmationViewProps extends StepUpConfirmationFormProps {
	readonly isPhone?: boolean;
	readonly setupSteps?: readonly SetupStepItem[];
	readonly footer?: ReactNode;
}

export function StepUpConfirmationView(props: StepUpConfirmationViewProps): ReactElement {
	const { isPhone, setupSteps, footer, ...formProps } = props;
	return (
		<CeremonyFrame isPhone={isPhone === true}>
			<div data-sb-view="step-up-confirmation" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title={formProps.heading ?? 'Confirm your changes'}
					description={
						formProps.description ??
						"Confirm it's you with your passkey, authenticator app, or a recovery code."
					}
				/>

				{setupSteps !== undefined && setupSteps.length > 0 ? (
					<SetupSteps steps={setupSteps} />
				) : null}

				<div className="mt-8">
					<StepUpConfirmationForm {...formProps} showCancel={formProps.onCancel !== undefined} />
				</div>

				{footer !== undefined ? <div className="mt-6">{footer}</div> : null}
			</div>
		</CeremonyFrame>
	);
}
