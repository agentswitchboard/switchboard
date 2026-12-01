import { cn } from 'cn';
import { CheckIcon, Link2Icon, SparklesIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';

import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
	CliContinuationView,
	CreateOrganizationView,
	FactorSetupView,
	SignInCardView,
	type SignInErrorState,
} from '../ceremony/index';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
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
	const [passkeyError, setPasskeyError] = useState<SignInErrorState | null>(null);
	const [oauthWorkspaces, setOAuthWorkspaces] = useState(true);
	const [oauthApprovals, setOAuthApprovals] = useState(false);

	const totpUri =
		'otpauth://totp/Switchboard:shravan@agentswitchboard.dev?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard';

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
			<SignInCardView
				isPhone={isPhone}
				passkeyPending={passkeyLoading}
				error={passkeyError}
				onPasskeySignIn={handlePasskeySignIn}
				onGitHubSignIn={(): void => {
					props.onNavigateFlow('firstrun');
				}}
				onGoogleSignIn={(): void => {
					props.onNavigateFlow('firstrun');
				}}
				turnstileSlot={
					state.turnstileVisible ? (
						<div className="flex items-center justify-between rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-xs text-muted-foreground">
							<div className="flex items-center gap-2">
								<span className="grid size-4 place-items-center rounded-full border border-positive-border bg-positive-tint text-positive">
									<CheckIcon className="size-3" />
								</span>
								<span>Success!</span>
							</div>
							<span className="text-faint-foreground">Cloudflare</span>
						</div>
					) : undefined
				}
			/>
		);
	}

	if (state.flow === 'cli') {
		return (
			<CliContinuationView
				cliLabel="codex-router CLI"
				accountEmail="shravan@agentswitchboard.dev"
				organizationName={state.organizationName}
				isPhone={isPhone}
				onContinueToCli={(): void => {
					toast.success('Session returned to codex-router CLI');
				}}
				onOpenInBrowser={(): void => {
					props.onNavigateFlow('app');
				}}
			/>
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
					<div className="mt-7">
						<Alert variant="info">
							<SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary-text" />
							<div>
								<AlertTitle>Suggested by agent</AlertTitle>
								<AlertDescription>
									Recommended enabling Read workspaces to link issues.
								</AlertDescription>
							</div>
						</Alert>
					</div>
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
					<div className="flex flex-1 flex-col">
						<Button
							type="button"
							size={isPhone ? 'xl' : 'lg'}
							onClick={(): void => {
								toast.success('Access approved for Linear');
							}}
						>
							Approve access
						</Button>
					</div>
					<Button
						type="button"
						variant="secondary"
						size={isPhone ? 'xl' : 'lg'}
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
			<CreateOrganizationView
				initialName={state.organizationName}
				isPhone={isPhone}
				onSubmit={({ name }): void => {
					props.onOrganizationCreated(name);
					toast.success(`Organization "${name}" created`);
					props.onNavigateFlow('app');
				}}
			/>
		);
	}

	return (
		<FactorSetupView
			activeTab={state.factorTab}
			onTabChange={props.onFactorTabChange}
			totpUri={totpUri}
			setupKey="JBSW Y3DP EHPK 3PXP"
			isPhone={isPhone}
			onAddPasskey={(): void => {
				props.onFactorEnrolled();
				toast.success('Passkey added');
				props.onNavigateFlow('app');
			}}
			onVerifyTotp={(): void => {
				props.onFactorEnrolled();
				toast.success('Authenticator app enabled');
				props.onNavigateFlow('app');
			}}
			onCopySetupKey={(): void => {
				toast.success('Setup key copied');
			}}
			onDismiss={(): void => {
				props.onNavigateFlow('app');
			}}
		/>
	);
}
