import { cn } from 'cn';
import { Building2Icon, TerminalIcon, UserIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { BrandMark, CeremonyFrame, CeremonyHeader } from './ceremony-frame';

export interface CliContinuationViewProps {
	readonly cliLabel: string;
	readonly accountEmail: string;
	readonly organizationName: string;
	readonly isPhone?: boolean;
	readonly pending?: boolean;
	readonly onContinueToCli: () => void;
	readonly onOpenInBrowser: () => void;
}

export function CliContinuationView(props: CliContinuationViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	return (
		<CeremonyFrame isPhone={isPhone}>
			<BrandMark />
			<CeremonyHeader
				icon={<TerminalIcon className="size-5" />}
				title={`Continue to ${props.cliLabel}`}
				description="Authorize your terminal session."
			/>

			<div className="mt-9 flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
				<div className="flex items-center justify-between gap-4 px-4 py-3.5">
					<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
						<UserIcon className="size-3.5" />
						<span>Account</span>
					</span>
					<span
						title={props.accountEmail}
						className="min-w-0 truncate text-right font-mono text-foreground"
					>
						{props.accountEmail}
					</span>
				</div>
				<div className="flex items-center justify-between gap-4 px-4 py-3.5">
					<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
						<Building2Icon className="size-3.5" />
						<span>Organization</span>
					</span>
					<span className="min-w-0 truncate text-right font-medium text-foreground">
						{props.organizationName}
					</span>
				</div>
			</div>

			<div className={cn('flex flex-col gap-3', isPhone ? 'mt-auto pt-8' : 'mt-9')}>
				<Button
					type="button"
					size="lg"
					disabled={props.pending === true}
					className={cn('w-full', isPhone ? 'h-11' : '')}
					onClick={props.onContinueToCli}
				>
					{props.pending === true ? <Spinner /> : <TerminalIcon />}
					<span>{props.pending === true ? 'Authorizing…' : 'Continue to CLI'}</span>
				</Button>
				<Button type="button" variant="ghost" className="w-full" onClick={props.onOpenInBrowser}>
					Open in browser
				</Button>
			</div>
		</CeremonyFrame>
	);
}
