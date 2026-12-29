import { CeremonyFrame, CeremonyHeader } from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Separator } from '@agent-collaboration/switchboard-ui/ui/separator';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { AlertCircleIcon, FingerprintIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { GitHubIcon, GoogleIcon } from '../icons/index';

export interface SignInErrorState {
	readonly title: string;
	readonly detail: string;
}

export interface SignInCardViewProps {
	readonly isPhone?: boolean;
	readonly passkeyPending?: boolean;
	readonly socialPending?: 'github' | 'google' | null;
	readonly error?: SignInErrorState | null;
	readonly statusMessage?: string | null;
	readonly turnstileSlot?: ReactNode;
	readonly onPasskeySignIn: () => void;
	readonly onGitHubSignIn: () => void;
	readonly onGoogleSignIn: () => void;
}

export function SignInCardView(props: SignInCardViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const actionButtonSize = isPhone ? 'xl' : 'lg';
	const busy =
		props.passkeyPending === true ||
		(props.socialPending !== undefined && props.socialPending !== null);

	return (
		<CeremonyFrame isPhone={isPhone} narrowCompactPadding>
			<div data-sb-view="sign-in-card" data-sb-first-content="" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<FingerprintIcon className="size-5" aria-hidden="true" />}
					title="Sign in to Switchboard"
					description="Passkey, GitHub, or Google."
				/>

				{props.error !== undefined && props.error !== null ? (
					<div className="mt-7">
						<Alert variant="destructive">
							<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
							<div>
								<AlertTitle>{props.error.title}</AlertTitle>
								<AlertDescription>{props.error.detail}</AlertDescription>
							</div>
						</Alert>
					</div>
				) : null}

				{props.statusMessage !== undefined &&
				props.statusMessage !== null &&
				props.statusMessage.length > 0 ? (
					<div className="mt-6">
						<Alert id="status" role="status" aria-live="polite" variant="destructive">
							<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
							<AlertDescription>{props.statusMessage}</AlertDescription>
						</Alert>
					</div>
				) : (
					<div id="status" role="status" aria-live="polite" className="sr-only" />
				)}

				<div className="mt-9 flex flex-col gap-3.5">
					<Button
						type="button"
						size={actionButtonSize}
						phoneHitbox
						disabled={busy}
						onClick={props.onPasskeySignIn}
					>
						{props.passkeyPending === true ? (
							<>
								<Spinner />
								<span>Waiting for passkey…</span>
							</>
						) : (
							<>
								<FingerprintIcon aria-hidden="true" />
								<span>Continue with Passkey</span>
							</>
						)}
					</Button>

					<div className="my-2 flex items-center gap-3 text-xs uppercase tracking-widest text-faint-foreground">
						<div className="flex-1">
							<Separator />
						</div>
						<span>or</span>
						<div className="flex-1">
							<Separator />
						</div>
					</div>

					<Button
						type="button"
						variant="secondary"
						size={actionButtonSize}
						phoneHitbox
						disabled={busy}
						onClick={props.onGitHubSignIn}
					>
						{props.socialPending === 'github' ? <Spinner /> : <GitHubIcon aria-hidden="true" />}
						<span>Continue with GitHub</span>
					</Button>
					<Button
						type="button"
						variant="secondary"
						size={actionButtonSize}
						phoneHitbox
						disabled={busy}
						onClick={props.onGoogleSignIn}
					>
						{props.socialPending === 'google' ? <Spinner /> : <GoogleIcon aria-hidden="true" />}
						<span>Continue with Google</span>
					</Button>
				</div>

				{props.turnstileSlot !== undefined ? (
					<div className={isPhone ? 'mt-auto pt-8' : 'mt-8'}>{props.turnstileSlot}</div>
				) : null}
			</div>
		</CeremonyFrame>
	);
}
