import { cn } from 'cn';
import {
	AlertCircleIcon,
	Building2Icon,
	CheckIcon,
	CopyIcon,
	KeyRoundIcon,
	Link2Icon,
	ShieldCheckIcon,
	SparklesIcon,
	TerminalIcon,
	UserIcon,
} from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { toast } from 'sonner';

import { buildTotpQrDataUri } from '../auth/totp-qr';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Separator } from '../ui/separator';
import { Spinner } from '../ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { BrandMark, CeremonyFrame, CeremonyHeader } from './ceremony-frame';
import type { PrototypeFlow, PrototypeState } from './prototype-state';

export function CeremonyViews(props: {
	readonly state: PrototypeState;
	readonly onNavigateFlow: (flow: PrototypeFlow) => void;
	readonly onFactorEnrolled: () => void;
	readonly onFactorTabChange: (tab: 'passkey' | 'totp') => void;
	readonly onOrganizationCreated: (cleanName: string) => void;
}): ReactElement {
	const { state } = props;
	const isPhone = state.viewport === 'phone';
	const [passkeyLoading, setPasskeyLoading] = useState(false);
	const [passkeyError, setPasskeyError] = useState<{ title: string; detail: string } | null>(null);
	const [orgName, setOrgName] = useState(state.organizationName);
	const [orgSlug, setOrgSlug] = useState(state.organizationName);
	const [slugCustomized, setSlugCustomized] = useState(false);
	const [showSlugEdit, setShowSlugEdit] = useState(false);
	const [oauthWorkspaces, setOAuthWorkspaces] = useState(true);
	const [oauthApprovals, setOAuthApprovals] = useState(false);
	const [totpCode, setTotpCode] = useState('');

	const totpUri =
		'otpauth://totp/Switchboard:shravan@agentswitchboard.dev?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard';
	const qrDataUri = useMemo(() => buildTotpQrDataUri(totpUri), [totpUri]);

	const handlePasskeySignIn = (): void => {
		setPasskeyLoading(true);
		setPasskeyError(null);
		window.setTimeout(() => {
			setPasskeyLoading(false);
			if (state.passkeySim === 'success') {
				props.onFactorEnrolled();
				toast.success('Signed in with Passkey');
				props.onNavigateFlow('app');
				return;
			}
			if (state.passkeySim === 'timeout') {
				setPasskeyError({
					title: 'Sign-in verification timed out',
					detail:
						'Cloudflare Turnstile did not respond in time. Try again or sign in with GitHub or Google.',
				});
				return;
			}
			setPasskeyError({
				title: 'No passkey found',
				detail: 'Sign in with GitHub or Google first, then add a passkey in Security.',
			});
		}, 650);
	};

	if (state.flow === 'signin') {
		return (
			<CeremonyFrame isPhone={isPhone}>
				<BrandMark />
				<CeremonyHeader
					icon={<KeyRoundIcon className="size-5" />}
					title="Sign in to Switchboard"
					description="Passkey, GitHub, or Google."
				/>

				{passkeyError !== null ? (
					<Alert variant="destructive" className="mt-7">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
						<div>
							<AlertTitle>{passkeyError.title}</AlertTitle>
							<AlertDescription>{passkeyError.detail}</AlertDescription>
						</div>
					</Alert>
				) : null}

				<div className="mt-9 flex flex-col gap-3.5">
					<Button
						type="button"
						size="lg"
						className={cn('w-full', isPhone ? 'h-11' : '')}
						disabled={passkeyLoading}
						onClick={handlePasskeySignIn}
					>
						{passkeyLoading ? (
							<>
								<Spinner />
								<span>Waiting for passkey…</span>
							</>
						) : (
							<>
								<KeyRoundIcon />
								<span>Continue with Passkey</span>
							</>
						)}
					</Button>

					<div className="my-2 flex items-center gap-3 text-xs uppercase tracking-widest text-faint-foreground">
						<Separator className="flex-1" />
						<span>or</span>
						<Separator className="flex-1" />
					</div>

					<Button
						type="button"
						variant="secondary"
						size="lg"
						className={cn('w-full', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							props.onNavigateFlow('firstrun');
						}}
					>
						Continue with GitHub
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="lg"
						className={cn('w-full', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							props.onNavigateFlow('firstrun');
						}}
					>
						Continue with Google
					</Button>
				</div>

				{state.turnstileVisible ? (
					<div
						className={cn(
							'flex items-center justify-between rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-xs text-muted-foreground',
							isPhone ? 'mt-auto pt-2.5' : 'mt-8',
						)}
					>
						<div className="flex items-center gap-2">
							<span className="grid size-4 place-items-center rounded-full border border-positive-border bg-positive-tint text-positive">
								<CheckIcon className="size-3" />
							</span>
							<span>Success!</span>
						</div>
						<span className="text-faint-foreground">Cloudflare</span>
					</div>
				) : null}
			</CeremonyFrame>
		);
	}

	if (state.flow === 'cli') {
		return (
			<CeremonyFrame isPhone={isPhone}>
				<BrandMark />
				<CeremonyHeader
					icon={<TerminalIcon className="size-5" />}
					title="Continue to codex-router CLI"
					description="Authorize your terminal session."
				/>

				<div className="mt-9 flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
					<div className="flex items-center justify-between gap-4 px-4 py-3.5">
						<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
							<UserIcon className="size-3.5" />
							<span>Account</span>
						</span>
						<span
							title="shravan@agentswitchboard.dev"
							className="min-w-0 truncate text-right font-mono text-foreground"
						>
							shravan@agentswitchboard.dev
						</span>
					</div>
					<div className="flex items-center justify-between gap-4 px-4 py-3.5">
						<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
							<Building2Icon className="size-3.5" />
							<span>Organization</span>
						</span>
						<span className="min-w-0 truncate text-right font-medium text-foreground">
							{state.organizationName}
						</span>
					</div>
				</div>

				<div className={cn('flex flex-col gap-3', isPhone ? 'mt-auto pt-8' : 'mt-9')}>
					<Button
						type="button"
						size="lg"
						className={cn('w-full', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							toast.success('Session returned to codex-router CLI');
						}}
					>
						<TerminalIcon />
						<span>Continue to CLI</span>
					</Button>
					<Button
						type="button"
						variant="ghost"
						className="w-full"
						onClick={(): void => {
							props.onNavigateFlow('app');
						}}
					>
						Open in browser
					</Button>
				</div>
			</CeremonyFrame>
		);
	}

	if (state.flow === 'oauth') {
		return (
			<CeremonyFrame isPhone={isPhone}>
				<BrandMark />
				<CeremonyHeader
					icon={<Link2Icon className="size-5" />}
					title="Authorize Linear"
					description={
						<>
							Choose permissions in{' '}
							<strong className="text-foreground">{state.organizationName}</strong>.
						</>
					}
				/>

				{state.showOAuthHint ? (
					<Alert variant="info" className="mt-7">
						<SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary-text" />
						<div>
							<AlertTitle>Suggested by agent</AlertTitle>
							<AlertDescription>
								Recommended enabling Read workspaces to link issues.
							</AlertDescription>
						</div>
					</Alert>
				) : null}

				<div className="mt-8 flex flex-col gap-3">
					<label className="flex items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-4 py-3.5">
						<div>
							<div className="text-sm font-medium text-foreground">Read organization profile</div>
							<div className="text-xs text-faint-foreground">Required</div>
						</div>
						<Checkbox checked disabled />
					</label>

					<label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-4 py-3.5 hover:border-border">
						<div>
							<div className="flex items-center gap-2">
								<span className="text-sm font-medium text-foreground">Read workspaces</span>
								{state.showOAuthHint ? <Badge variant="composer">Suggested</Badge> : null}
							</div>
							<div className="text-xs text-faint-foreground">
								List workspace names and descriptions
							</div>
						</div>
						<Checkbox
							checked={oauthWorkspaces}
							onCheckedChange={(checked): void => {
								setOAuthWorkspaces(checked);
							}}
						/>
					</label>

					<label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-4 py-3.5 hover:border-border">
						<div>
							<div className="text-sm font-medium text-foreground">Request approvals</div>
							<div className="text-xs text-faint-foreground">Submit actions for human approval</div>
						</div>
						<Checkbox
							checked={oauthApprovals}
							onCheckedChange={(checked): void => {
								setOAuthApprovals(checked);
							}}
						/>
					</label>
				</div>

				<div className={cn('flex gap-3', isPhone ? 'mt-auto pt-8' : 'mt-9')}>
					<Button
						type="button"
						size="lg"
						className={cn('flex-1', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							toast.success('Access approved for Linear');
						}}
					>
						Approve access
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="lg"
						className={isPhone ? 'h-11' : ''}
						onClick={(): void => {
							toast('Authorization cancelled');
						}}
					>
						Cancel
					</Button>
				</div>
			</CeremonyFrame>
		);
	}

	if (state.flow === 'firstrun') {
		return (
			<CeremonyFrame isPhone={isPhone}>
				<BrandMark />
				<CeremonyHeader
					icon={<Building2Icon className="size-5" />}
					title="Create your organization"
					description="Home for your workspaces, machines, and approvals."
				/>

				<div className="mt-9 flex flex-1 flex-col gap-5">
					<div className="flex flex-col gap-2">
						<label
							htmlFor="firstrun-org-name"
							className="text-xs font-medium text-muted-foreground"
						>
							Organization name
						</label>
						<Input
							id="firstrun-org-name"
							value={orgName}
							placeholder="Acme Engineering"
							className={isPhone ? 'h-11' : ''}
							onChange={(event): void => {
								const nextName = event.target.value;
								setOrgName(nextName);
								if (!slugCustomized) {
									setOrgSlug(
										nextName
											.trim()
											.toLowerCase()
											.replace(/[^a-z0-9]+/g, '-')
											.replace(/^-+|-+$/g, ''),
									);
								}
							}}
						/>
						<div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-faint-foreground">
							<span className="min-w-0 truncate font-mono">
								switchboard.app/{orgSlug || 'your-org'}
							</span>
							<button
								type="button"
								className="shrink-0 text-primary-text hover:underline"
								onClick={(): void => {
									setShowSlugEdit((prev) => !prev);
								}}
							>
								{showSlugEdit ? 'Done' : 'Edit handle'}
							</button>
						</div>
					</div>

					{showSlugEdit ? (
						<div className="flex flex-col gap-2">
							<label
								htmlFor="firstrun-org-slug"
								className="text-xs font-medium text-muted-foreground"
							>
								URL handle
							</label>
							<Input
								id="firstrun-org-slug"
								className={cn('font-mono', isPhone ? 'h-11' : '')}
								value={orgSlug}
								onChange={(event): void => {
									setSlugCustomized(true);
									setOrgSlug(
										event.target.value
											.toLowerCase()
											.replace(/[^a-z0-9-]+/g, '')
											.replace(/^-+/, ''),
									);
								}}
							/>
						</div>
					) : null}

					<div className={isPhone ? 'mt-auto pt-8' : 'pt-3'}>
						<Button
							type="button"
							size="lg"
							className={cn('w-full', isPhone ? 'h-11' : '')}
							onClick={(): void => {
								const cleanName = orgName.trim() || 'staging';
								props.onOrganizationCreated(cleanName);
								toast.success(`Organization "${cleanName}" created`);
								props.onNavigateFlow('app');
							}}
						>
							Create organization
						</Button>
					</div>
				</div>
			</CeremonyFrame>
		);
	}

	return (
		<CeremonyFrame isPhone={isPhone} wide>
			<BrandMark />
			<CeremonyHeader
				icon={<ShieldCheckIcon className="size-5" />}
				title="Add a security factor"
				description="Required for machine enrollments and sensitive fleet changes."
			/>

			<Tabs
				value={state.factorTab}
				onValueChange={(nextValue): void => {
					if (nextValue === 'passkey' || nextValue === 'totp') {
						props.onFactorTabChange(nextValue);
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
							className={cn('mt-6 w-full', isPhone ? 'h-11' : '')}
							onClick={(): void => {
								props.onFactorEnrolled();
								toast.success('Passkey added');
								props.onNavigateFlow('app');
							}}
						>
							<KeyRoundIcon />
							<span>Add Passkey</span>
						</Button>
					</div>
				</TabsContent>

				<TabsContent value="totp" className="pt-2">
					<div className={cn('grid gap-5', isPhone ? 'grid-cols-1' : 'grid-cols-2')}>
						<div className="flex items-center justify-center rounded-lg border border-border bg-qr-canvas p-4">
							<img src={qrDataUri} alt="Authenticator QR code" className="sb-qr-image size-40" />
						</div>
						<div className="flex flex-col gap-4">
							<div className="flex flex-col gap-1.5">
								<label
									htmlFor="setup-key-field"
									className="text-xs font-medium text-muted-foreground"
								>
									Setup key
								</label>
								<div className="flex gap-1.5">
									<Input
										id="setup-key-field"
										readOnly
										value="JBSW Y3DP EHPK 3PXP"
										className="h-9 font-mono text-xs"
									/>
									<Button
										type="button"
										variant="secondary"
										size="icon"
										aria-label="Copy setup key"
										onClick={(): void => {
											toast.success('Setup key copied');
										}}
									>
										<CopyIcon className="size-3.5" />
									</Button>
								</div>
							</div>
							<div className="flex flex-col gap-1.5">
								<label
									htmlFor="totp-code-field"
									className="text-xs font-medium text-muted-foreground"
								>
									6-digit code
								</label>
								<Input
									id="totp-code-field"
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
							<a href={totpUri} className="text-xs font-medium text-primary-text hover:underline">
								Open in authenticator app →
							</a>
						</div>
					</div>
					<Button
						type="button"
						size="lg"
						className={cn('mt-6 w-full', isPhone ? 'h-11' : '')}
						onClick={(): void => {
							props.onFactorEnrolled();
							toast.success('Authenticator app enabled');
							props.onNavigateFlow('app');
						}}
					>
						Verify and continue
					</Button>
				</TabsContent>
			</Tabs>

			<Button
				type="button"
				variant="ghost"
				className="mt-3 w-full"
				onClick={(): void => {
					props.onNavigateFlow('app');
				}}
			>
				Not now
			</Button>
		</CeremonyFrame>
	);
}
