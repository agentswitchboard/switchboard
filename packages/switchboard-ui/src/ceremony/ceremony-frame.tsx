import { cn } from 'cn';
import type { ReactElement, ReactNode } from 'react';

import { BrandMark, CeremonyMark, SwitchboardBrandIcon } from '../ui/brand-mark';
import { Card } from '../ui/card';

export { BrandMark, CeremonyMark, SwitchboardBrandIcon };

export interface CeremonyHeaderProps {
	/** The step's icon, shown as the corner badge on the ceremony mark. */
	readonly icon: ReactNode;
	readonly title: string;
	readonly description: ReactNode;
}

/**
 * A ceremony's opening row: the brand mark carrying the step's icon, beside the title. It is the
 * view's only brand mark, so it sits at the top of the card with no separate wordmark above it.
 */
export function CeremonyHeader(props: CeremonyHeaderProps): ReactElement {
	return (
		<div className="flex items-start gap-3.5">
			<CeremonyMark badge={props.icon} />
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
	/** Sign-in only: gives a 360px screen's card the 300px its verification widget needs. */
	readonly narrowCompactPadding?: boolean;
	readonly children: ReactNode;
}

export function CeremonyFrame(props: CeremonyFrameProps): ReactElement {
	if (props.isPhone === true) {
		return (
			<main
				data-sb-frame="ceremony-frame"
				className="sb-ceremony-surface flex flex-1 flex-col px-6 pt-14 pb-10"
			>
				<div className="flex flex-1 flex-col">{props.children}</div>
			</main>
		);
	}

	return (
		<main
			data-sb-frame="ceremony-frame"
			data-sb-narrow-compact={props.narrowCompactPadding === true ? 'true' : undefined}
			className="sb-ceremony-surface flex min-h-screen flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6 sm:py-12"
		>
			<div className={cn('w-full', props.wide === true ? 'max-w-xl' : 'max-w-lg')}>
				<Card emphasis="strong" padding="lg" elevation="overlay">
					{props.children}
				</Card>
			</div>
		</main>
	);
}
