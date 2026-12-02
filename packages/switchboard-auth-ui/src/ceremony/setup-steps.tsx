import { CircleCheckIcon, CircleDotIcon, CircleIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export type SetupStepStatus = 'done' | 'current' | 'upcoming';

export interface SetupStepItem {
	readonly title: string;
	readonly status: SetupStepStatus;
	readonly note?: string;
}

const stepStatusLabel: Readonly<Record<SetupStepStatus, string>> = {
	done: 'Done',
	current: 'Current step',
	upcoming: 'Upcoming',
};

function StepMarker(props: { readonly status: SetupStepStatus }): ReactElement {
	switch (props.status) {
		case 'done':
			return <CircleCheckIcon aria-hidden="true" className="size-4 text-positive" />;
		case 'current':
			return <CircleDotIcon aria-hidden="true" className="size-4 text-primary-text" />;
		case 'upcoming':
			return <CircleIcon aria-hidden="true" className="size-4 text-faint-foreground" />;
		default:
			return props.status satisfies never;
	}
}

export function SetupSteps(props: { readonly steps: readonly SetupStepItem[] }): ReactElement {
	return (
		<ol
			aria-label="Setup steps"
			className="mt-6 flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-input px-4 py-3.5"
		>
			{props.steps.map((step) => (
				<li
					key={step.title}
					aria-current={step.status === 'current' ? 'step' : undefined}
					className="flex items-start gap-2.5"
				>
					<span className="mt-0.5 shrink-0">
						<StepMarker status={step.status} />
					</span>
					<div className="flex min-w-0 flex-col gap-0.5">
						<h2
							className={
								step.status === 'upcoming'
									? 'text-xs font-medium text-faint-foreground'
									: 'text-xs font-semibold text-foreground'
							}
						>
							{step.title}
						</h2>
						<span className="sr-only">{stepStatusLabel[step.status]}</span>
						{step.status === 'upcoming' && step.note !== undefined ? (
							<p className="text-xs text-muted-foreground">{step.note}</p>
						) : null}
					</div>
				</li>
			))}
		</ol>
	);
}
