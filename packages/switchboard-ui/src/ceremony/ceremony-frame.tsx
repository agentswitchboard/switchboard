import { cn } from 'cn';
import type { ReactElement, ReactNode } from 'react';

import { Card } from '../ui/card';

export function BrandMark(): ReactElement {
	return (
		<div className="inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight text-foreground">
			<span className="sb-brand-mark grid size-6 place-items-center rounded-md text-xs font-extrabold text-primary-foreground">
				S
			</span>
			<span>Switchboard</span>
		</div>
	);
}

export interface CeremonyHeaderProps {
	readonly icon: ReactNode;
	readonly title: string;
	readonly description: ReactNode;
}

export function CeremonyHeader(props: CeremonyHeaderProps): ReactElement {
	return (
		<div className="mt-8 flex items-start gap-3.5">
			<span className="grid size-12 shrink-0 place-items-center rounded-xl border border-border bg-input text-primary-text">
				{props.icon}
			</span>
			<div className="flex min-w-0 flex-col gap-1 pt-0.5">
				<h1 className="text-xl leading-tight font-semibold tracking-tight text-foreground">
					{props.title}
				</h1>
				<p className="text-sm leading-snug text-muted-foreground">{props.description}</p>
			</div>
		</div>
	);
}

export interface CeremonyFrameProps {
	readonly isPhone?: boolean;
	readonly wide?: boolean;
	readonly children: ReactNode;
}

export function CeremonyFrame(props: CeremonyFrameProps): ReactElement {
	if (props.isPhone === true) {
		return (
			<div className="sb-ceremony-surface flex flex-1 flex-col px-6 pt-14 pb-10">
				<div className="flex flex-1 flex-col">{props.children}</div>
			</div>
		);
	}

	return (
		<div className="sb-ceremony-surface flex min-h-screen flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6 sm:py-12">
			<div className={cn('w-full', props.wide === true ? 'max-w-xl' : 'max-w-lg')}>
				<Card emphasis="strong" padding="lg" elevation="overlay">
					{props.children}
				</Card>
			</div>
		</div>
	);
}
