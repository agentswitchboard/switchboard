// Third-party notices: THIRD_PARTY_NOTICES.md#better-auth-ui (repository root).
'use client';

/** Switchboard's confirm-it's-you step before a change: a passkey where the
 * page offers one, an authenticator code, or a recovery code as the
 * alternative. Composes Better Auth UI's verify hooks, code field and auth
 * form; the server records the confirmation. */
import { Alert, AlertDescription } from '@agent-collaboration/tool-access-ui/ui/alert';
import { Button } from '@agent-collaboration/tool-access-ui/ui/button';
import { Spinner } from '@agent-collaboration/tool-access-ui/ui/spinner';
import type { TwoFactorAuthClient } from '@better-auth-ui/core/plugins/two-factor';
import { twoFactorPlugin } from '@better-auth-ui/core/plugins/two-factor';
import { useAuth, useAuthPlugin } from '@better-auth-ui/react';
import { useVerifyBackupCode, useVerifyTotp } from '@better-auth-ui/react/plugins/two-factor';
import { Fingerprint } from 'lucide-react';
import type * as React from 'react';
import { useEffect, useRef, useState } from 'react';

import { submitAuthForm, useAuthForm } from '../auth-form';
import { OtpField } from '../otp-field';

type ConfirmationMethod = 'app-code' | 'recovery-code';
type PasskeyConfirmation = 'idle' | 'pending' | 'failed';

export interface ConfirmSecondFactorStepProps {
	/** Called once the server has accepted the confirmation. */
	readonly onConfirmed: () => void;
	/** The page's passkey confirmation; true once the server accepted it. Offered first when given. */
	readonly onConfirmPasskey?: () => Promise<boolean>;
	readonly labels: {
		readonly appCodeDescription: string;
		readonly confirm: string;
		readonly recoveryCode: string;
		readonly recoveryCodeDescription: string;
		readonly useRecoveryCode: string;
		readonly useAppCode: string;
		readonly confirmWithPasskey?: string;
		readonly passkeyFailed?: string;
	};
}

const defaultPasskeyLabels = {
	confirmWithPasskey: 'Confirm with passkey',
	passkeyFailed: "Passkey confirmation didn't complete. Try again, or use a code instead.",
} as const;

export function ConfirmSecondFactorStep({
	onConfirmed,
	onConfirmPasskey,
	labels,
}: ConfirmSecondFactorStepProps): React.ReactElement {
	const [passkey, setPasskey] = useState<PasskeyConfirmation>('idle');
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);
	// The provider is given a client built with twoFactorClient(); Better Auth's
	// client is a Proxy, so this is a typed contract, not a runtime probe.
	const { authClient: twoFactorClient } = useAuth<TwoFactorAuthClient>();
	const { codeLength, localization: twoFactorLocalization } = useAuthPlugin(twoFactorPlugin);
	const [method, setMethod] = useState<ConfirmationMethod>('app-code');
	const { mutateAsync: verifyTotp, isPending: isVerifyingAppCode } = useVerifyTotp(
		twoFactorClient,
		{ onError: () => form.setFieldValue('code', ''), onSuccess: onConfirmed },
	);
	const { mutateAsync: verifyBackupCode, isPending: isVerifyingRecoveryCode } = useVerifyBackupCode(
		twoFactorClient,
		{ onSuccess: onConfirmed },
	);
	const isPending = isVerifyingAppCode || isVerifyingRecoveryCode || passkey === 'pending';

	function confirmWithPasskey(confirm: () => Promise<boolean>): void {
		if (isPending) return;
		setPasskey('pending');
		const settle = (confirmed: boolean): void => {
			if (!mounted.current) return;
			setPasskey(confirmed ? 'idle' : 'failed');
			if (confirmed) onConfirmed();
		};
		void confirm().then(settle, () => settle(false));
	}

	const form = useAuthForm({
		defaultValues: { code: '' },
		onSubmit: async ({ value }) => {
			if (method === 'app-code') {
				if (value.code.length === codeLength) await verifyTotp({ code: value.code });
				return;
			}
			await verifyBackupCode({ code: value.code.trim() });
		},
	});

	return (
		<form.AppForm>
			<form.AuthFormRoot className="flex flex-col gap-4">
				{onConfirmPasskey !== undefined && (
					<>
						<Button
							type="button"
							className="w-full"
							disabled={isPending}
							onClick={() => confirmWithPasskey(onConfirmPasskey)}
						>
							{passkey === 'pending' ? <Spinner /> : <Fingerprint />}
							{labels.confirmWithPasskey ?? defaultPasskeyLabels.confirmWithPasskey}
						</Button>
						{passkey === 'failed' && (
							<Alert role="alert" variant="destructive">
								<AlertDescription>
									{labels.passkeyFailed ?? defaultPasskeyLabels.passkeyFailed}
								</AlertDescription>
							</Alert>
						)}
					</>
				)}
				{method === 'app-code' ? (
					<>
						<p className="text-sm text-muted-foreground">{labels.appCodeDescription}</p>
						<form.AppField name="code">
							{(field) => (
								<OtpField
									autoFocus
									className="w-full"
									disabled={isPending}
									label={twoFactorLocalization.authenticatorCode}
									length={codeLength}
									name={field.name}
									value={field.state.value}
									onChange={field.handleChange}
									onComplete={() => {
										submitAuthForm(form).catch(() => undefined);
									}}
								/>
							)}
						</form.AppField>
					</>
				) : (
					<>
						<p className="text-sm text-muted-foreground">{labels.recoveryCodeDescription}</p>
						<form.AppField name="code">
							{(field) => (
								<field.AuthFormTextField
									label={labels.recoveryCode}
									autoComplete="off"
									disabled={isPending}
								/>
							)}
						</form.AppField>
					</>
				)}

				<form.AuthFormServerError />

				<form.Subscribe selector={(state) => state.values.code}>
					{(code) => (
						<form.AuthFormSubmitButton
							className="w-full"
							isPending={isPending}
							disabled={
								isPending ||
								(method === 'app-code' ? code.length !== codeLength : code.trim().length === 0)
							}
						>
							{labels.confirm}
						</form.AuthFormSubmitButton>
					)}
				</form.Subscribe>

				<Button
					type="button"
					variant="link"
					className="self-center text-muted-foreground"
					disabled={isPending}
					onClick={() => {
						form.setFieldValue('code', '');
						setMethod(method === 'app-code' ? 'recovery-code' : 'app-code');
					}}
				>
					{method === 'app-code' ? labels.useRecoveryCode : labels.useAppCode}
				</Button>
			</form.AuthFormRoot>
		</form.AppForm>
	);
}
