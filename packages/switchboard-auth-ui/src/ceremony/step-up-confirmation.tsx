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
import { Separator } from '@agent-collaboration/switchboard-ui/ui/separator';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { AlertCircleIcon, FingerprintIcon, KeyRoundIcon, ShieldCheckIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { SetupSteps, type SetupStepItem } from './setup-steps';

export type StepUpPendingMethod = 'passkey' | 'app' | 'recovery' | null;

export interface StepUpConfirmationFormProps {
	readonly heading?: string;
	readonly description?: string;
	readonly pendingMethod?: StepUpPendingMethod;
	readonly errorMessage?: string | null;
	readonly showPasskeyOption?: boolean;
	readonly showCancel?: boolean;
	readonly onConfirmPasskey?: () => void;
	readonly onConfirmAppCode: (code: string) => void;
	readonly onConfirmRecoveryCode: (code: string) => void;
	readonly onCancel?: () => void;
}

/**
 * Unified presentational step-up confirmation form (Passkey + 6-digit TOTP OtpInput + Recovery Code).
 * Replaces both `ConfirmSecondFactorStep` and `TwoFactorChallenge`.
 */
export function StepUpConfirmationForm(props: StepUpConfirmationFormProps): ReactElement {
	const [appCode, setAppCode] = useState('');
	const [recoveryCode, setRecoveryCode] = useState('');
	const busy = props.pendingMethod !== undefined && props.pendingMethod !== null;
	const showPasskey = props.showPasskeyOption !== false && props.onConfirmPasskey !== undefined;

	return (
		<section
			id="step-up"
			aria-labelledby="step-up-heading"
			aria-busy={busy}
			className="flex flex-col gap-4 rounded-lg border border-warning-border bg-input p-5"
		>
			<div className="flex flex-col gap-1">
				<div className="flex items-center gap-2">
					<ShieldCheckIcon aria-hidden="true" className="size-4 text-warning" />
					<h2 id="step-up-heading" className="text-sm font-semibold text-foreground">
						{props.heading ?? "Confirm it's you"}
					</h2>
				</div>
				<p className="text-xs text-muted-foreground">
					{props.description ?? 'Confirm with a recent security factor before continuing.'}
				</p>
			</div>

			{props.errorMessage !== undefined &&
			props.errorMessage !== null &&
			props.errorMessage.length > 0 ? (
				<Alert id="step-up-error" role="alert" variant="destructive">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					<AlertDescription data-slot="field-error">{props.errorMessage}</AlertDescription>
				</Alert>
			) : null}

			{showPasskey ? (
				<div className="flex flex-col gap-3">
					<Button
						type="button"
						id="step-up-passkey"
						size="lg"
						disabled={busy}
						onClick={props.onConfirmPasskey}
					>
						{props.pendingMethod === 'passkey' ? (
							<Spinner />
						) : (
							<FingerprintIcon aria-hidden="true" />
						)}
						<span>
							{props.pendingMethod === 'passkey' ? 'Confirming…' : 'Confirm with passkey'}
						</span>
					</Button>
					<div className="flex items-center gap-3 text-xs uppercase tracking-widest text-faint-foreground">
						<div className="flex-1">
							<Separator />
						</div>
						<span>or use a code</span>
						<div className="flex-1">
							<Separator />
						</div>
					</div>
				</div>
			) : null}

			<form
				id="step-up-app"
				className="flex flex-col gap-3"
				onSubmit={(event): void => {
					event.preventDefault();
					const raw = new FormData(event.currentTarget).get('code');
					const submitted = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : appCode;
					props.onConfirmAppCode(submitted);
				}}
			>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="step-up-app-code" className="text-xs font-medium text-muted-foreground">
						App code
					</label>
					<OtpInput
						id="step-up-app-code"
						name="code"
						value={appCode}
						disabled={busy}
						ariaLabel="App code"
						onChange={setAppCode}
						onComplete={(completed): void => {
							if (!busy) {
								props.onConfirmAppCode(completed);
							}
						}}
					/>
				</div>
				<div className="flex flex-col">
					<Button type="submit" variant={showPasskey ? 'secondary' : 'default'} disabled={busy}>
						{props.pendingMethod === 'app' ? (
							<Spinner />
						) : (
							<ShieldCheckIcon className="size-4" aria-hidden="true" />
						)}
						<span>{props.pendingMethod === 'app' ? 'Confirming…' : 'Confirm app'}</span>
					</Button>
				</div>
			</form>

			<form
				id="step-up-recovery"
				className="flex flex-col gap-3 border-t border-border-subtle pt-4"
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
						onChange={(event): void => {
							setRecoveryCode(event.target.value);
						}}
						required
					/>
				</div>
				<div className="flex flex-col">
					<Button type="submit" variant="secondary" disabled={busy}>
						{props.pendingMethod === 'recovery' ? (
							<Spinner />
						) : (
							<KeyRoundIcon className="size-4" aria-hidden="true" />
						)}
						<span>{props.pendingMethod === 'recovery' ? 'Confirming…' : 'Use recovery code'}</span>
					</Button>
				</div>
			</form>

			{props.showCancel !== false && props.onCancel !== undefined ? (
				<div className="flex justify-end">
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
				</div>
			) : null}
		</section>
	);
}

export interface StepUpConfirmationDialogProps extends StepUpConfirmationFormProps {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
}

export function StepUpConfirmationDialog(props: StepUpConfirmationDialogProps): ReactElement {
	const { open, onOpenChange, ...formProps } = props;
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{formProps.heading ?? "Confirm it's you"}</AlertDialogTitle>
					<AlertDialogDescription>
						{formProps.description ?? 'A recent security confirmation is required for this action.'}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<StepUpConfirmationForm
					{...formProps}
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
