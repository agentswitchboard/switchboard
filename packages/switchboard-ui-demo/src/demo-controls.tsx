import { Button } from '@agent-collaboration/switchboard-ui';
import type { ReactElement } from 'react';

import type { PrototypeFlow, ViewportMode } from './prototype-state';

interface DemoControlsProps {
	readonly viewport: ViewportMode;
	readonly flow: PrototypeFlow;
	readonly onViewport: (mode: ViewportMode) => void;
	readonly onFlow: (flow: PrototypeFlow) => void;
	readonly onReset: () => void;
}

const VIEWPORT_ITEMS = [
	{ id: 'desktop', label: 'Desktop 1440px' },
	{ id: 'phone', label: 'Phone 390px' },
] as const satisfies readonly { readonly id: ViewportMode; readonly label: string }[];

const FLOW_ITEMS = [
	{ id: 'app', label: 'Signed-In App' },
	{ id: 'signin', label: 'Sign-In' },
	{ id: 'cli', label: 'CLI Handoff' },
	{ id: 'firstrun', label: 'First-Run Org' },
	{ id: 'stepup', label: 'Add Factor' },
] as const satisfies readonly { readonly id: PrototypeFlow; readonly label: string }[];

export function DemoControls(props: DemoControlsProps): ReactElement {
	return (
		<header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border-subtle bg-harness px-4 py-2.5">
			<div role="group" aria-label="Viewport" className="flex flex-wrap items-center gap-1">
				<span className="mr-1 text-xs font-medium text-muted-foreground">Viewport</span>
				{VIEWPORT_ITEMS.map(({ id, label }) => (
					<Button
						key={id}
						type="button"
						size="sm"
						variant={props.viewport === id ? 'secondary' : 'ghost'}
						aria-pressed={props.viewport === id}
						onClick={(): void => props.onViewport(id)}
					>
						{label}
					</Button>
				))}
			</div>
			<nav aria-label="Demo screens" className="flex flex-wrap items-center gap-1">
				{FLOW_ITEMS.map(({ id, label }) => (
					<Button
						key={id}
						type="button"
						size="sm"
						variant={props.flow === id ? 'secondary' : 'ghost'}
						aria-pressed={props.flow === id}
						onClick={(): void => props.onFlow(id)}
					>
						{label}
					</Button>
				))}
			</nav>
			<div className="ml-auto">
				<Button type="button" variant="ghost" size="sm" onClick={props.onReset}>
					Reset demo state
				</Button>
			</div>
		</header>
	);
}
