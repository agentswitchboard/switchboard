import { cn } from 'cn';
import { CheckIcon, CopyIcon, KeyRoundIcon, ShieldCheckIcon } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';

import { buildTotpQrDataUri } from '../auth/totp-qr';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Spinner } from '../ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { BrandMark, CeremonyFrame, CeremonyHeader } from './ceremony-frame';

const TOTP_CODE_LENGTH = 6;
const OTPAUTH_URI_PREFIX = 'otpauth://';

export interface FactorSetupViewProps {
	readonly activeTab: 'passkey' | 'totp';
	readonly onTabChange: (tab: 'passkey' | 'totp') => void;
	readonly totpUri: string;
	readonly setupKey: string;
	readonly isPhone?: boolean;
	readonly passkeyPending?: boolean;
	readonly totpPending?: boolean;
	readonly errorMessage?: string | null;
	readonly onAddPasskey: () => void;
	readonly onVerifyTotp: (code: string) => void;
	readonly onCopySetupKey?: (setupKey: string) => void;
	readonly onDismiss?: () => void;
}

/**
 * Passkey-first factor enrollment view with 1Password-compatible TOTP QR
 * (<img src="data:image/svg+xml,...">), above-the-fold Setup Key, otpauth://
 * link, and numeric one-time-code input.
 */
export function FactorSetupView(props: FactorSetupViewProps): ReactElement {
	const [totpCode, setTotpCode] = useState('');
	const [copied, setCopied] = useState(false);
	const qrDataUri = useMemo(() => buildTotpQrDataUri(props.totpUri), [props.totpUri]);
	const isPhone = props.isPhone === true;
	const actionButtonSize = isPhone ? 'xl' : 'lg';
	// Only an otpauth:// URI may become a link: an empty or foreign URI would reload the page or
	// leave the ceremony instead of opening an authenticator app.
	const hasAuthenticatorDeepLink = props.totpUri.startsWith(OTPAUTH_URI_PREFIX);

	const handleCopy = (): void => {
		setCopied(true);
		props.onCopySetupKey?.(props.setupKey);
		window.setTimeout(() => {
			setCopied(false);
		}, 1800);
	};

	return (
		<CeremonyFrame isPhone={isPhone} wide>
			<BrandMark />
			<CeremonyHeader
				icon={<ShieldCheckIcon className="size-5" />}
				title="Add a security factor"
				description="Required for machine enrollments and sensitive fleet changes."
			/>

			{props.errorMessage !== undefined && props.errorMessage !== null ? (
				<div className="mt-6">
					<Alert variant="destructive">
						<div>
							<AlertTitle>Verification failed</AlertTitle>
							<AlertDescription>{props.errorMessage}</AlertDescription>
						</div>
					</Alert>
				</div>
			) : null}

			<div className="mt-8 flex flex-1 flex-col">
				<Tabs
					value={props.activeTab}
					onValueChange={(nextValue): void => {
						if (nextValue === 'passkey' || nextValue === 'totp') {
							props.onTabChange(nextValue);
						}
					}}
				>
					<TabsList>
						<TabsTrigger value="passkey">Passkey</TabsTrigger>
						<TabsTrigger value="totp">Authenticator App</TabsTrigger>
					</TabsList>

					<TabsContent value="passkey">
						<div className="pt-2">
							<div className="rounded-lg border border-border-subtle bg-input p-5">
								<div className="text-sm font-semibold text-foreground">
									Use 1Password, Touch ID, or a security key
								</div>
								<p className="mt-1.5 text-xs text-muted-foreground">
									Fastest way to sign in and approve machine enrollments without typing codes.
								</p>
								<div className="mt-6 flex flex-col">
									<Button
										type="button"
										size={actionButtonSize}
										disabled={props.passkeyPending === true}
										onClick={props.onAddPasskey}
									>
										{props.passkeyPending === true ? <Spinner /> : <KeyRoundIcon />}
										<span>{props.passkeyPending === true ? 'Adding passkey…' : 'Add Passkey'}</span>
									</Button>
								</div>
							</div>
						</div>
					</TabsContent>

					<TabsContent value="totp">
						<div className="pt-2">
							<div
								className={cn('grid gap-5', isPhone ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}
							>
								<div className="flex items-center justify-center rounded-lg border border-border bg-qr-canvas p-4">
									<img
										src={qrDataUri}
										alt="Authenticator QR code"
										className="sb-qr-image size-40"
									/>
								</div>
								<div className="flex flex-col gap-4">
									<div className="flex flex-col gap-1.5">
										<label
											htmlFor="sb-setup-key-field"
											className="text-xs font-medium text-muted-foreground"
										>
											Setup key
										</label>
										<div className="flex gap-1.5">
											<Input
												id="sb-setup-key-field"
												readOnly
												value={props.setupKey}
												typography="mono-sm"
											/>
											<Button
												type="button"
												variant="secondary"
												size="icon"
												aria-label={copied ? 'Setup key copied' : 'Copy setup key'}
												onClick={handleCopy}
											>
												{copied ? (
													<CheckIcon className="size-3.5" />
												) : (
													<CopyIcon className="size-3.5" />
												)}
											</Button>
										</div>
									</div>

									<div className="flex flex-col gap-1.5">
										<label
											htmlFor="sb-totp-code-field"
											className="text-xs font-medium text-muted-foreground"
										>
											6-digit code
										</label>
										<Input
											id="sb-totp-code-field"
											inputMode="numeric"
											autoComplete="one-time-code"
											maxLength={TOTP_CODE_LENGTH}
											placeholder="000 000"
											value={totpCode}
											typography="code"
											onChange={(event): void => {
												setTotpCode(event.target.value.replace(/\D/g, ''));
											}}
										/>
									</div>

									{hasAuthenticatorDeepLink ? (
										<a
											href={props.totpUri}
											className="text-xs font-medium text-primary-text hover:underline"
										>
											Open in authenticator app →
										</a>
									) : null}
								</div>
							</div>
							<div className="mt-6 flex flex-col">
								<Button
									type="button"
									size={actionButtonSize}
									disabled={props.totpPending === true || totpCode.length !== TOTP_CODE_LENGTH}
									onClick={(): void => {
										props.onVerifyTotp(totpCode);
									}}
								>
									{props.totpPending === true ? <Spinner /> : null}
									<span>{props.totpPending === true ? 'Verifying…' : 'Verify and continue'}</span>
								</Button>
							</div>
						</div>
					</TabsContent>
				</Tabs>
			</div>

			{props.onDismiss !== undefined ? (
				<div className="mt-3 flex flex-col">
					<Button type="button" variant="ghost" onClick={props.onDismiss}>
						Not now
					</Button>
				</div>
			) : null}
		</CeremonyFrame>
	);
}
