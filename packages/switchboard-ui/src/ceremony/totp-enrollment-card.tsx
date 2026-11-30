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
				<Alert variant="destructive" className="mt-6">
					<div>
						<AlertTitle>Verification failed</AlertTitle>
						<AlertDescription>{props.errorMessage}</AlertDescription>
					</div>
				</Alert>
			) : null}

			<Tabs
				value={props.activeTab}
				onValueChange={(nextValue): void => {
					if (nextValue === 'passkey' || nextValue === 'totp') {
						props.onTabChange(nextValue);
					}
				}}
				className="mt-8 flex-1"
			>
				<TabsList>
					<TabsTrigger value="passkey">Passkey</TabsTrigger>
					<TabsTrigger value="totp">Authenticator App</TabsTrigger>
				</TabsList>

				<TabsContent value="passkey" className="pt-2">
					<div className="rounded-lg border border-border-subtle bg-input p-5">
						<div className="text-sm font-semibold text-foreground">
							Use 1Password, Touch ID, or a security key
						</div>
						<p className="mt-1.5 text-xs text-muted-foreground">
							Fastest way to sign in and approve machine enrollments without typing codes.
						</p>
						<Button
							type="button"
							size="lg"
							disabled={props.passkeyPending === true}
							className={cn('mt-6 w-full', isPhone ? 'h-11' : '')}
							onClick={props.onAddPasskey}
						>
							{props.passkeyPending === true ? <Spinner /> : <KeyRoundIcon />}
							<span>{props.passkeyPending === true ? 'Adding passkey…' : 'Add Passkey'}</span>
						</Button>
					</div>
				</TabsContent>

				<TabsContent value="totp" className="pt-2">
					<div className={cn('grid gap-5', isPhone ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
						<div className="flex items-center justify-center rounded-lg border border-border bg-qr-canvas p-4">
							<img src={qrDataUri} alt="Authenticator QR code" className="sb-qr-image size-40" />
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
										className="h-9 font-mono text-xs"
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
									maxLength={6}
									placeholder="000 000"
									value={totpCode}
									className="font-mono tracking-widest"
									onChange={(event): void => {
										setTotpCode(event.target.value.replace(/\D/g, ''));
									}}
								/>
							</div>

							<a
								href={props.totpUri}
								className="text-xs font-medium text-primary-text hover:underline"
							>
								Open in authenticator app →
							</a>
						</div>
					</div>
					<Button
						type="button"
						size="lg"
						disabled={props.totpPending === true}
						className={cn('mt-6 w-full', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							props.onVerifyTotp(totpCode);
						}}
					>
						{props.totpPending === true ? <Spinner /> : null}
						<span>{props.totpPending === true ? 'Verifying…' : 'Verify and continue'}</span>
					</Button>
				</TabsContent>
			</Tabs>

			{props.onDismiss !== undefined ? (
				<Button type="button" variant="ghost" className="mt-3 w-full" onClick={props.onDismiss}>
					Not now
				</Button>
			) : null}
		</CeremonyFrame>
	);
}
