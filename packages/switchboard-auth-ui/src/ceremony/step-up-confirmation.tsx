import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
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

export interface StepUpConfirmationFormProps {
	readonly heading?: string;
	readonly description?: string;
	readonly pendingMethod?: StepUpPendingMethod;
	readonly errorMessage?: string | null;
	readonly showPasskeyOption?: boolean;
	readonly showCancel?: boolean;
	/**
	 * Inside a dialog whose header already names the confirmation: no card frame and no heading of
	 * its own (the dialog's title carries `step-up-heading`).
	 */
	readonly embedded?: boolean;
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
	const method: StepUpMethodView =
		requestedMethod === 'passkey' && !showPasskey ? 'app' : requestedMethod;
	const embedded = props.embedded === true;

	const selectMethod = (next: StepUpMethodView): void => {
		if (props.activeMethod === undefined) setUncontrolledMethod(next);
		props.onActiveMethodChange?.(next);
	};
	const passkeyAgain: readonly MethodLink[] = showPasskey
		? [{ label: 'Try passkey again', method: 'passkey' }]
		: [];
	const methodLinks: readonly MethodLink[] =
		method === 'passkey'
			? [{ label: 'Use a 6-digit code', method: 'app' }]
			: method === 'app'
				? [{ label: 'Use a recovery code', method: 'recovery' }, ...passkeyAgain]
				: [{ label: 'Use a 6-digit code', method: 'app' }, ...passkeyAgain];

	return (
		<section
			id="step-up"
			aria-labelledby={stepUpHeadingId}
			aria-busy={busy}
			data-sb-step-up-method={method}
			className={
				embedded
					? 'flex w-full flex-col gap-4'
					: 'mx-auto flex w-full max-w-sm flex-col gap-4 rounded-lg border border-warning-border bg-input p-5'
			}
		>
			{embedded ? null : (
				<div className="flex flex-col gap-1">
					<div className="flex items-center gap-2">
						<ShieldCheckIcon aria-hidden="true" className="size-4 text-warning" />
						<h2 id={stepUpHeadingId} className="text-sm font-semibold text-foreground">
							{props.heading ?? "Confirm it's you"}
						</h2>
					</div>
					<p className="text-xs text-muted-foreground">
						{props.description ?? defaultFormDescription}
					</p>
				</div>
			)}

			{props.errorMessage !== undefined &&
			props.errorMessage !== null &&
			props.errorMessage.length > 0 ? (
				<Alert id="step-up-error" role="alert" variant="destructive">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					<AlertDescription data-slot="field-error">{props.errorMessage}</AlertDescription>
				</Alert>
			) : null}

			{method === 'passkey' ? (
				<Button
					type="button"
					id="step-up-passkey"
					size="lg"
					className="w-full justify-center"
					disabled={busy}
					onClick={props.onConfirmPasskey}
				>
					{props.pendingMethod === 'passkey' ? <Spinner /> : <FingerprintIcon aria-hidden="true" />}
					<span>{props.pendingMethod === 'passkey' ? 'Confirming…' : 'Confirm with passkey'}</span>
				</Button>
			) : null}

			{method === 'app' ? (
				<form
					id="step-up-app"
					className="flex flex-col gap-3"
					onSubmit={(event): void => {
						event.preventDefault();
						const raw = new FormData(event.currentTarget).get('code');
						const submitted =
							typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : appCode;
						props.onConfirmAppCode(submitted);
					}}
				>
					<div className="flex flex-col items-center gap-1.5">
						<label htmlFor="step-up-app-code" className="text-xs font-medium text-muted-foreground">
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
					<Button type="submit" className="w-full justify-center" disabled={busy}>
						{props.pendingMethod === 'app' ? (
							<Spinner />
						) : (
							<ShieldCheckIcon className="size-4" aria-hidden="true" />
						)}
						<span>{props.pendingMethod === 'app' ? 'Confirming…' : 'Confirm app'}</span>
					</Button>
				</form>
			) : null}

			{method === 'recovery' ? (
				<form
					id="step-up-recovery"
					className="flex flex-col gap-3"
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
					<Button type="submit" className="w-full justify-center" disabled={busy}>
						{props.pendingMethod === 'recovery' ? (
							<Spinner />
						) : (
							<KeyRoundIcon className="size-4" aria-hidden="true" />
						)}
						<span>{props.pendingMethod === 'recovery' ? 'Confirming…' : 'Use recovery code'}</span>
					</Button>
				</form>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1">
					{methodLinks.map((link) => (
						<Button
							key={link.method}
							type="button"
							variant="ghost-faint"
							size="xs"
							data-sb-step-up-switch={link.method}
							disabled={busy}
							onClick={(): void => {
								selectMethod(link.method);
							}}
						>
							{link.label}
						</Button>
					))}
				</div>
				{props.showCancel !== false && props.onCancel !== undefined ? (
					<Button
						type="button"
						id="step-up-cancel"
						variant="ghost"
						size="sm"
						disabled={busy}
						onClick={props.onCancel}
					>
						Cancel
					</Button>
				) : null}
			</div>
		</section>
	);
}

export interface StepUpConfirmationDialogProps extends Omit<
	StepUpConfirmationFormProps,
	'embedded'
> {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}

/** The step-up form in a compact centered dialog whose header names it once. */
export function StepUpConfirmationDialog(props: StepUpConfirmationDialogProps): ReactElement {
	const { open, onOpenChange, ...formProps } = props;
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="max-w-sm gap-5" data-sb-step-up-dialog="">
				<AlertDialogHeader>
					<div className="flex items-center gap-2">
						<ShieldCheckIcon aria-hidden="true" className="size-4 text-warning" />
						<AlertDialogTitle id={stepUpHeadingId} className="text-foreground">
							{formProps.heading ?? "Confirm it's you"}
						</AlertDialogTitle>
					</div>
					<AlertDialogDescription>
						{formProps.description ?? defaultFormDescription}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<StepUpConfirmationForm
					{...formProps}
					embedded
					onCancel={(): void => {
						formProps.onCancel?.();
						onOpenChange(false);
					}}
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
				<BrandMark />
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
