import { cn } from 'cn';
import { AlertCircleIcon, KeyRoundIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Button } from '../ui/button';
import { Separator } from '../ui/separator';
import { Spinner } from '../ui/spinner';
import { BrandMark, CeremonyFrame, CeremonyHeader } from './ceremony-frame';

export interface SignInErrorState {
	readonly title: string;
	readonly detail: string;
}

export interface SignInCardViewProps {
	readonly isPhone?: boolean;
	readonly passkeyPending?: boolean;
	readonly socialPending?: 'github' | 'google' | null;
	readonly error?: SignInErrorState | null;
	readonly turnstileSlot?: ReactNode;
	readonly onPasskeySignIn: () => void;
	readonly onGitHubSignIn: () => void;
	readonly onGoogleSignIn: () => void;
}

export function SignInCardView(props: SignInCardViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const busy =
		props.passkeyPending === true ||
		(props.socialPending !== undefined && props.socialPending !== null);

	return (
		<CeremonyFrame isPhone={isPhone}>
			<BrandMark />
			<CeremonyHeader
				icon={<KeyRoundIcon className="size-5" />}
				title="Sign in to Switchboard"
				description="Passkey, GitHub, or Google."
			/>

			{props.error !== undefined && props.error !== null ? (
				<Alert variant="destructive" className="mt-7">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					<div>
						<AlertTitle>{props.error.title}</AlertTitle>
						<AlertDescription>{props.error.detail}</AlertDescription>
					</div>
				</Alert>
			) : null}

			<div className="mt-9 flex flex-col gap-3.5">
				<Button
					type="button"
					size="lg"
					className={cn('w-full', isPhone ? 'h-11' : '')}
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
					disabled={busy}
					onClick={props.onGitHubSignIn}
				>
					{props.socialPending === 'github' ? <Spinner /> : null}
					<span>Continue with GitHub</span>
				</Button>
				<Button
					type="button"
					variant="secondary"
					size="lg"
					className={cn('w-full', isPhone ? 'h-11' : '')}
					disabled={busy}
					onClick={props.onGoogleSignIn}
				>
					{props.socialPending === 'google' ? <Spinner /> : null}
					<span>Continue with Google</span>
				</Button>
			</div>

			{props.turnstileSlot !== undefined ? (
				<div className={isPhone ? 'mt-auto pt-8' : 'mt-8'}>{props.turnstileSlot}</div>
			) : null}
		</CeremonyFrame>
	);
}
