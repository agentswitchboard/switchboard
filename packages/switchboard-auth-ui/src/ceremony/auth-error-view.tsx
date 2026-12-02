import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { AlertCircleIcon, ShieldCheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export interface AuthErrorViewProps {
	readonly heading: string;
	readonly description: string;
	readonly errorCode?: string | null;
	readonly steps: readonly string[];
	readonly commandLineRetryCommand?: string | null;
	readonly backHref?: string;
	readonly backLabel?: string;
	readonly isPhone?: boolean;
}

export function AuthErrorView(props: AuthErrorViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const backHref = props.backHref ?? '/sign-in';
	const backLabel = props.backLabel ?? 'Back to Sign in';

	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="auth-error" className="flex flex-1 flex-col">
				<BrandMark />
				<CeremonyHeader
					icon={<AlertCircleIcon className="size-5 text-destructive" aria-hidden="true" />}
					title={props.heading}
					description={props.description}
				/>

				{props.errorCode !== undefined && props.errorCode !== null ? (
					<p
						data-error-code=""
						className="mt-6 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-xs text-muted-foreground"
					>
						Error code:{' '}
						<code className="font-mono break-all text-foreground">{props.errorCode}</code>
					</p>
				) : null}

				<ul
					aria-label="What to do next"
					className="mt-6 flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground"
				>
					{props.steps.map((step) => (
						<li key={step}>{step}</li>
					))}
					{props.commandLineRetryCommand !== undefined && props.commandLineRetryCommand !== null ? (
						<li>
							Signing in from the command line? Run{' '}
							<kbd className="rounded border border-border-subtle bg-input px-1.5 py-0.5 font-mono text-xs text-foreground">
								{props.commandLineRetryCommand}
							</kbd>{' '}
							again in your terminal and use the new link it opens.
						</li>
					) : null}
				</ul>

				<div className="mt-8 flex flex-col">
					<a href={backHref} className={buttonVariants({ size: isPhone ? 'xl' : 'lg' })}>
						{backLabel}
					</a>
				</div>
			</div>
		</CeremonyFrame>
	);
}

export interface ConsentNoticeLink {
	readonly href: string;
	readonly label: string;
	readonly primary?: boolean;
}

export interface ConsentNoticeViewProps {
	readonly links: readonly ConsentNoticeLink[];
	readonly isPhone?: boolean;
}

export function ConsentNoticeView(props: ConsentNoticeViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="consent-notice" className="flex flex-1 flex-col">
				<BrandMark />
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title="No extra consent needed"
					description="Switchboard's built-in clients don't require a separate consent step. Continue to your account below."
				/>
				<div className="mt-8 flex flex-col gap-2.5">
					{props.links.map((link) => (
						<a
							key={link.href}
							href={link.href}
							className={buttonVariants({
								size: isPhone ? 'xl' : 'lg',
								variant: link.primary === true ? 'default' : 'secondary',
							})}
						>
							{link.label}
						</a>
					))}
				</div>
			</div>
		</CeremonyFrame>
	);
}
