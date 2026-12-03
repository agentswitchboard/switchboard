import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { cn } from 'cn';
import {
	AlertCircleIcon,
	Building2Icon,
	ExternalLinkIcon,
	TerminalIcon,
	UserIcon,
} from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

export interface CliContinuationViewProps {
	readonly cliLabel: string;
	readonly accountEmail: string;
	readonly organizationName: string;
	readonly organizationId?: string | null;
	readonly isPhone?: boolean;
	readonly pending?: boolean;
	readonly disabled?: boolean;
	readonly fleetContinuation?: boolean;
	readonly noticeMessage?: string | null;
	readonly statusMessage?: string | null;
	readonly statusTone?: 'info' | 'destructive';
	readonly buttonLabel?: string;
	readonly extraContent?: ReactNode;
	readonly onContinueToCli: () => void;
	readonly onOpenInBrowser?: () => void;
}

export function CliContinuationView(props: CliContinuationViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const actionLabel = props.buttonLabel ?? 'Continue to CLI';

	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="cli-continuation" className="flex flex-1 flex-col">
				<BrandMark />
				<CeremonyHeader
					icon={<TerminalIcon className="size-5" aria-hidden="true" />}
					title={`Continue to ${props.cliLabel}`}
					description="Authorize your terminal session."
				/>

				{props.noticeMessage !== undefined && props.noticeMessage !== null ? (
					<div
						className="mt-6"
						data-fleet-cli-continuation={props.fleetContinuation === true ? '' : undefined}
					>
						<Alert variant="info">
							<div>
								<AlertDescription>{props.noticeMessage}</AlertDescription>
							</div>
						</Alert>
					</div>
				) : null}

				{props.statusMessage !== undefined &&
				props.statusMessage !== null &&
				props.statusMessage.length > 0 ? (
					<div className="mt-6">
						<Alert
							id="status"
							role="status"
							aria-live="polite"
							variant={props.statusTone === 'info' ? 'info' : 'destructive'}
						>
							{props.statusTone === 'info' ? null : (
								<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
							)}
							<div>
								<AlertTitle>
									{props.statusTone === 'info' ? 'Status' : 'Authorization notice'}
								</AlertTitle>
								<AlertDescription>{props.statusMessage}</AlertDescription>
							</div>
						</Alert>
					</div>
				) : (
					<div id="status" role="status" aria-live="polite" className="sr-only" />
				)}

				<div className="mt-9 flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
					{props.accountEmail.trim().length > 0 ? (
						<div className="flex items-center justify-between gap-4 px-4 py-3.5">
							<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
								<UserIcon className="size-3.5" aria-hidden="true" />
								<span>Account</span>
							</span>
							<span
								title={props.accountEmail}
								className="min-w-0 truncate text-right font-mono text-foreground"
							>
								{props.accountEmail}
							</span>
						</div>
					) : null}
					<div
						data-organization-id={props.organizationId ?? undefined}
						className="flex items-center justify-between gap-4 px-4 py-3.5"
					>
						<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
							<Building2Icon className="size-3.5" aria-hidden="true" />
							<span>Organization</span>
						</span>
						<span className="min-w-0 truncate text-right font-medium text-foreground">
							{props.organizationName}
						</span>
					</div>
				</div>

				{props.extraContent !== undefined ? <div className="mt-6">{props.extraContent}</div> : null}

				<form
					id="owner-sign-in"
					className={cn('flex flex-col gap-3', isPhone ? 'mt-auto pt-8' : 'mt-9')}
					onSubmit={(event): void => {
						event.preventDefault();
						props.onContinueToCli();
					}}
				>
					<Button
						type="submit"
						size={isPhone ? 'xl' : 'lg'}
						disabled={props.pending === true || props.disabled === true}
					>
						{props.pending === true ? <Spinner /> : <TerminalIcon aria-hidden="true" />}
						<span>{props.pending === true ? 'Authorizing…' : actionLabel}</span>
					</Button>
					{props.onOpenInBrowser !== undefined ? (
						<Button type="button" variant="ghost" onClick={props.onOpenInBrowser}>
							<ExternalLinkIcon className="size-4" aria-hidden="true" />
							<span>Open in browser</span>
						</Button>
					) : null}
				</form>
			</div>
		</CeremonyFrame>
	);
}
