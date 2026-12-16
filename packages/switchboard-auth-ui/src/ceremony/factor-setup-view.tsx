import { CeremonyFrame, CeremonyHeader } from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { OtpInput } from '@agent-collaboration/switchboard-ui/ui/otp-input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@agent-collaboration/switchboard-ui/ui/tabs';
import { cn } from 'cn';
import {
	CheckIcon,
	CopyIcon,
	FingerprintIcon,
	KeyRoundIcon,
	ShieldCheckIcon,
	SmartphoneIcon,
	XIcon,
} from 'lucide-react';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { buildTotpQrDataUri } from '../auth/totp-qr';
import { SetupSteps, type SetupStepItem } from './setup-steps';

const TOTP_CODE_LENGTH = 6;
const OTPAUTH_URI_PREFIX = 'otpauth://';

export interface FactorSetupViewProps {
	readonly activeTab: 'passkey' | 'totp';
	readonly onTabChange: (tab: 'passkey' | 'totp') => void;
	readonly totpUri: string;
	readonly setupKey: string;
	readonly backupCodes?: readonly string[];
	readonly isPhone?: boolean;
	readonly showPasskeyTab?: boolean;
	readonly passkeyPending?: boolean;
	readonly totpStarting?: boolean;
	readonly totpPending?: boolean;
	readonly errorMessage?: string | null;
	readonly setupSteps?: readonly SetupStepItem[];
	readonly footer?: ReactNode;
	readonly onAddPasskey?: () => void;
	readonly onStartTotp?: () => void;
	readonly onVerifyTotp: (code: string) => void;
	readonly onCopySetupKey?: (setupKey: string) => void;
	readonly onDismiss?: () => void;
}

/**
 * Passkey-first factor enrollment view with 1Password-compatible TOTP QR
 * (<img src="data:image/svg+xml,...">), above-the-fold Setup Key, otpauth://
 * link, and pure Base UI numeric OtpInput (zero inline <style> CSP leaks).
 */
export function FactorSetupView(props: FactorSetupViewProps): ReactElement {
	const [totpCode, setTotpCode] = useState('');
	const [copied, setCopied] = useState(false);
	const hasTotpSetup = props.totpUri.length > 0 || props.setupKey.length > 0;
	const qrDataUri = useMemo(
		() => (props.totpUri.length > 0 ? buildTotpQrDataUri(props.totpUri) : ''),
		[props.totpUri],
	);
	const isPhone = props.isPhone === true;
	const actionButtonSize = isPhone ? 'xl' : 'lg';
	const hasAuthenticatorDeepLink = props.totpUri.startsWith(OTPAUTH_URI_PREFIX);
	const showPasskeyTab = props.showPasskeyTab !== false && props.onAddPasskey !== undefined;

	const handleCopy = (): void => {
		setCopied(true);
		props.onCopySetupKey?.(props.setupKey);
		window.setTimeout(() => {
			setCopied(false);
		}, 1800);
	};

	const totpPanel = hasTotpSetup ? (
		<div className="flex flex-col gap-5 pt-2">
			<div className={cn('grid gap-5', isPhone ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
				<div
					id="factor-qr"
					className="flex items-center justify-center rounded-lg border border-border bg-qr-canvas p-4"
				>
					{qrDataUri.length > 0 ? (
						<img src={qrDataUri} alt="Authenticator QR code" className="sb-qr-image size-40" />
					) : null}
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
							<Input id="sb-setup-key-field" readOnly value={props.setupKey} typography="mono-sm" />
							<Button
								type="button"
								variant="secondary"
								size="icon"
								aria-label={copied ? 'Setup key copied' : 'Copy setup key'}
								onClick={handleCopy}
							>
								{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
							</Button>
						</div>
						<code id="totp-secret" className="sr-only">
							{props.setupKey}
						</code>
						<code id="totp-uri" className="sr-only">
							{props.totpUri}
						</code>
					</div>

					<div className="flex flex-col gap-1.5">
						<label
							htmlFor="sb-totp-code-field"
							className="text-xs font-medium text-muted-foreground"
						>
							6-digit code
						</label>
						<OtpInput
							id="sb-totp-code-field"
							name="code"
							value={totpCode}
							disabled={props.totpPending === true}
							ariaLabel="6-digit code"
							onChange={setTotpCode}
							onComplete={(completed): void => {
								if (props.totpPending !== true) {
									props.onVerifyTotp(completed);
								}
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

			{props.backupCodes !== undefined && props.backupCodes.length > 0 ? (
				<div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-input p-4">
					<div className="text-xs font-semibold text-foreground">Save your recovery codes</div>
					<p className="text-xs text-muted-foreground">
						Each code works once. Keep them somewhere safe.
					</p>
					<ul className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-xs text-foreground">
						{props.backupCodes.map((code) => (
							<li key={code} className="rounded border border-border-subtle bg-card px-2.5 py-1.5">
								<code>{code}</code>
							</li>
						))}
					</ul>
				</div>
			) : null}

			<div className="flex flex-col">
				<Button
					type="button"
					size={actionButtonSize}
					disabled={props.totpPending === true || totpCode.length !== TOTP_CODE_LENGTH}
					onClick={(): void => {
						props.onVerifyTotp(totpCode);
					}}
				>
					{props.totpPending === true ? (
						<Spinner />
					) : (
						<CheckIcon className="size-4" aria-hidden="true" />
					)}
					<span>{props.totpPending === true ? 'Verifying…' : 'Verify and continue'}</span>
				</Button>
			</div>
		</div>
	) : (
		<div className="pt-2">
			<div className="rounded-lg border border-border-subtle bg-input p-5">
				<div className="text-sm font-semibold text-foreground">Set up authenticator app</div>
				<p className="mt-1.5 text-xs text-muted-foreground">
					Scan a QR code with 1Password, Google Authenticator, or any TOTP app, enter the 6-digit
					code it shows, and save your recovery codes.
				</p>
				<div className="mt-6 flex flex-col">
					<Button
						type="button"
						size={actionButtonSize}
						disabled={props.totpStarting === true || props.onStartTotp === undefined}
						onClick={props.onStartTotp}
					>
						{props.totpStarting === true ? (
							<Spinner />
						) : (
							<SmartphoneIcon className="size-4" aria-hidden="true" />
						)}
						<span>
							{props.totpStarting === true ? 'Starting setup…' : 'Set up authenticator app'}
						</span>
					</Button>
				</div>
			</div>
		</div>
	);

	return (
		<CeremonyFrame isPhone={isPhone} wide>
			<div data-sb-view="factor-setup" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title="Add a security factor"
					description="Required for machine enrollments and sensitive fleet changes."
				/>

				{props.setupSteps !== undefined && props.setupSteps.length > 0 ? (
					<SetupSteps steps={props.setupSteps} />
				) : null}

				{props.errorMessage !== undefined && props.errorMessage !== null ? (
					<div className="mt-6">
						<Alert id="status" role="status" aria-live="polite" variant="destructive">
							<div>
								<AlertTitle>Verification failed</AlertTitle>
								<AlertDescription>{props.errorMessage}</AlertDescription>
							</div>
						</Alert>
					</div>
				) : (
					<div id="status" role="status" aria-live="polite" className="sr-only" />
				)}

				<div className="mt-8 flex flex-1 flex-col">
					{showPasskeyTab ? (
						<Tabs
							value={props.activeTab}
							onValueChange={(nextValue): void => {
								if (nextValue === 'passkey' || nextValue === 'totp') {
									props.onTabChange(nextValue);
								}
							}}
						>
							<TabsList variant="underline">
								<TabsTrigger value="passkey">
									<KeyRoundIcon className="size-3.5" aria-hidden="true" />
									Passkey
								</TabsTrigger>
								<TabsTrigger value="totp">
									<SmartphoneIcon className="size-3.5" aria-hidden="true" />
									Authenticator App
								</TabsTrigger>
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
												{props.passkeyPending === true ? (
													<Spinner />
												) : (
													<FingerprintIcon aria-hidden="true" />
												)}
												<span>
													{props.passkeyPending === true ? 'Adding passkey…' : 'Add Passkey'}
												</span>
											</Button>
										</div>
									</div>
								</div>
							</TabsContent>

							<TabsContent value="totp">{totpPanel}</TabsContent>
						</Tabs>
					) : (
						totpPanel
					)}
				</div>

				{props.onDismiss !== undefined ? (
					<div className="mt-3 flex flex-col">
						<Button type="button" variant="ghost" onClick={props.onDismiss}>
							<XIcon className="size-3.5" aria-hidden="true" />
							Not now
						</Button>
					</div>
				) : null}

				{props.footer !== undefined ? <div className="mt-6">{props.footer}</div> : null}
			</div>
		</CeremonyFrame>
	);
}
