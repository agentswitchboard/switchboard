import { Button } from '@agent-collaboration/switchboard-ui';
import type { ReactElement } from 'react';

import type { PasskeyBehavior, PrototypeFlow, StepUpStyle, ViewportMode } from './prototype-state';

interface DemoControlsProps {
	readonly viewport: ViewportMode;
	readonly flow: PrototypeFlow;
	readonly stepUpStyle: StepUpStyle;
	readonly passkeyBehavior: PasskeyBehavior;
	readonly onViewport: (mode: ViewportMode) => void;
	readonly onFlow: (flow: PrototypeFlow) => void;
	readonly onStepUpStyle: (style: StepUpStyle) => void;
	readonly onPasskeyBehavior: (behavior: PasskeyBehavior) => void;
	readonly onReset: () => void;
}

const STEP_UP_STYLE_ITEMS = [
	{ id: 'button-card', label: 'Button → Card' },
	{ id: 'button-dialog', label: 'Button → Dialog' },
	{ id: 'inline-card', label: 'Inline Card' },
	{ id: 'dialog', label: 'Dialog' },
] as const satisfies readonly { readonly id: StepUpStyle; readonly label: string }[];

const PASSKEY_BEHAVIOR_ITEMS = [
	{ id: 'fails-first', label: 'Fails 1st' },
	{ id: 'passes', label: 'Passes' },
] as const satisfies readonly { readonly id: PasskeyBehavior; readonly label: string }[];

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
			<div role="group" aria-label="Step-up style" className="flex flex-wrap items-center gap-1">
				<span className="mr-1 text-xs font-medium text-muted-foreground">Step-Up</span>
				{STEP_UP_STYLE_ITEMS.map(({ id, label }) => (
					<Button
						key={id}
						type="button"
						size="sm"
						variant={props.stepUpStyle === id ? 'secondary' : 'ghost'}
						aria-pressed={props.stepUpStyle === id}
						onClick={(): void => props.onStepUpStyle(id)}
					>
						{label}
					</Button>
				))}
			</div>
			<div
				role="group"
				aria-label="Simulated passkey"
				className="flex flex-wrap items-center gap-1"
			>
				<span className="mr-1 text-xs font-medium text-muted-foreground">Passkey</span>
				{PASSKEY_BEHAVIOR_ITEMS.map(({ id, label }) => (
					<Button
						key={id}
						type="button"
						size="sm"
						variant={props.passkeyBehavior === id ? 'secondary' : 'ghost'}
						aria-pressed={props.passkeyBehavior === id}
						onClick={(): void => props.onPasskeyBehavior(id)}
					>
						{label}
					</Button>
				))}
			</div>
			<div className="ml-auto">
				<Button type="button" variant="ghost" size="sm" onClick={props.onReset}>
					Reset demo state
				</Button>
			</div>
		</header>
	);
}
