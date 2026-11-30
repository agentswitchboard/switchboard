import { cn } from 'cn';
import { SlidersHorizontalIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '../ui/button';
import {
	SCREEN_NOTES,
	type FontPreset,
	type InboxMode,
	type PasskeyOutcomeSim,
	type PrototypeFlow,
	type PrototypeState,
	type ViewportMode,
} from './prototype-state';

interface PrototypeSidebarProps {
	readonly state: PrototypeState;
	readonly onHide: () => void;
	readonly onShow: () => void;
	readonly onViewport: (mode: ViewportMode) => void;
	readonly onFontPreset: (preset: FontPreset) => void;
	readonly onFlow: (flow: PrototypeFlow) => void;
	readonly onPasskeySim: (sim: PasskeyOutcomeSim) => void;
	readonly onTurnstileVisible: (visible: boolean) => void;
	readonly onHasFactor: (hasFactor: boolean) => void;
	readonly onInboxMode: (mode: InboxMode) => void;
	readonly onShowOAuthHint: (show: boolean) => void;
	readonly onReset: () => void;
}

const FLOW_ITEMS: readonly {
	readonly id: PrototypeFlow;
	readonly label: string;
	readonly hint: string;
}[] = [
	{ id: 'fonts', label: '0. Font & Type Lab', hint: 'compare' },
	{ id: 'signin', label: '1A. Sign-In', hint: '/sign-in' },
	{ id: 'cli', label: '1B. CLI Handoff', hint: '?resume' },
	{ id: 'oauth', label: '1C. OAuth Consent', hint: '/oauth' },
	{ id: 'firstrun', label: '2A. First-Run Org', hint: 'new user' },
	{ id: 'stepup', label: '2B. Add Factor', hint: '1Password' },
	{ id: 'app', label: '3. Signed-In App', hint: 'canvas' },
];

const FONT_ITEMS: readonly { readonly id: FontPreset; readonly label: string }[] = [
	{ id: 'native', label: 'SF Pro' },
	{ id: 'geist', label: 'Geist' },
	{ id: 'inter', label: 'Inter' },
	{ id: 'plex', label: 'Plex' },
];

export function PrototypeSidebar(props: PrototypeSidebarProps): ReactElement {
	const { state } = props;

	if (state.sidebarHidden) {
		return (
			<Button
				type="button"
				variant="secondary"
				size="sm"
				onClick={props.onShow}
				className="fixed right-4 bottom-4 z-50 rounded-full shadow-lg"
			>
				<SlidersHorizontalIcon className="size-3.5" />
				Prototype Controls
			</Button>
		);
	}

	return (
		<aside
			aria-label="Prototype test controls"
			className="sticky top-0 z-40 flex h-screen w-68 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border-subtle bg-harness p-3.5 text-xs"
		>
			<div className="flex items-center justify-between border-b border-border-subtle pb-2.5">
				<span className="font-semibold text-foreground">Prototype Controls</span>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="h-6 px-2 text-xs"
					onClick={props.onHide}
				>
					Hide
				</Button>
			</div>

			<div className="flex flex-col gap-1.5">
				<span className="px-1 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
					Viewport
				</span>
				<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-muted p-0.5">
					<button
						type="button"
						onClick={(): void => {
							props.onViewport('desktop');
						}}
						className={cn(
							'rounded-sm px-2 py-1 font-medium transition-colors',
							state.viewport === 'desktop'
								? 'bg-control-active text-foreground'
								: 'text-faint-foreground hover:text-foreground',
						)}
					>
						Desktop 1440px
					</button>
					<button
						type="button"
						onClick={(): void => {
							props.onViewport('phone');
						}}
						className={cn(
							'rounded-sm px-2 py-1 font-medium transition-colors',
							state.viewport === 'phone'
								? 'bg-control-active text-foreground'
								: 'text-faint-foreground hover:text-foreground',
						)}
					>
						iPhone 16 Pro
					</button>
				</div>
			</div>

			<div className="flex flex-col gap-1.5">
				<span className="px-1 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
					Screens &amp; Flows
				</span>
				<div className="flex flex-col gap-0.5">
					{FLOW_ITEMS.map((item) => (
						<button
							key={item.id}
							type="button"
							onClick={(): void => {
								props.onFlow(item.id);
							}}
							className={cn(
								'flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left font-medium transition-colors',
								state.flow === item.id
									? 'border-primary/30 bg-primary-tint text-primary-text'
									: 'border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground',
							)}
						>
							<span>{item.label}</span>
							<span className="font-mono text-xs text-faint-foreground">{item.hint}</span>
						</button>
					))}
				</div>
			</div>

			<div className="flex flex-col gap-1.5">
				<span className="px-1 text-xs font-semibold uppercase tracking-wider text-faint-foreground">
					Test Scenarios
				</span>
				<div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-muted/70 p-2.5">
					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">Font Pairing</span>
						<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-input p-0.5">
							{FONT_ITEMS.map((item) => (
								<button
									key={item.id}
									type="button"
									onClick={(): void => {
										props.onFontPreset(item.id);
									}}
									className={cn(
										'rounded-sm px-1.5 py-1 font-medium transition-colors',
										state.fontPreset === item.id
											? 'bg-control-active text-foreground'
											: 'text-faint-foreground hover:text-foreground',
									)}
								>
									{item.label}
								</button>
							))}
						</div>
					</div>

					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">Passkey Sign-In Outcome</span>
						<div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-input p-0.5">
							{(['success', 'timeout', 'nopasskey'] as const).map((sim) => (
								<button
									key={sim}
									type="button"
									onClick={(): void => {
										props.onPasskeySim(sim);
									}}
									className={cn(
										'rounded-sm px-1.5 py-1 font-medium transition-colors',
										state.passkeySim === sim
											? 'bg-control-active text-foreground'
											: 'text-faint-foreground hover:text-foreground',
									)}
								>
									{sim === 'success' ? 'Success' : sim === 'timeout' ? 'Timeout' : 'None'}
								</button>
							))}
						</div>
					</div>

					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">Turnstile Widget</span>
						<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-input p-0.5">
							<button
								type="button"
								onClick={(): void => {
									props.onTurnstileVisible(true);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									state.turnstileVisible
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Compact
							</button>
							<button
								type="button"
								onClick={(): void => {
									props.onTurnstileVisible(false);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									!state.turnstileVisible
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Hidden
							</button>
						</div>
					</div>

					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">Account 2FA State</span>
						<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-input p-0.5">
							<button
								type="button"
								onClick={(): void => {
									props.onHasFactor(false);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									!state.hasFactor
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								No 2FA yet
							</button>
							<button
								type="button"
								onClick={(): void => {
									props.onHasFactor(true);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									state.hasFactor
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Passkey set
							</button>
						</div>
					</div>

					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">Approvals Inbox</span>
						<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-input p-0.5">
							<button
								type="button"
								onClick={(): void => {
									props.onInboxMode('populated');
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									state.inboxMode === 'populated'
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								2 waiting
							</button>
							<button
								type="button"
								onClick={(): void => {
									props.onInboxMode('empty');
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									state.inboxMode === 'empty'
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Empty
							</button>
						</div>
					</div>

					<div className="flex flex-col gap-1">
						<span className="font-medium text-muted-foreground">OAuth Agent Suggestion</span>
						<div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-input p-0.5">
							<button
								type="button"
								onClick={(): void => {
									props.onShowOAuthHint(true);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									state.showOAuthHint
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Shown
							</button>
							<button
								type="button"
								onClick={(): void => {
									props.onShowOAuthHint(false);
								}}
								className={cn(
									'rounded-sm px-2 py-1 font-medium transition-colors',
									!state.showOAuthHint
										? 'bg-control-active text-foreground'
										: 'text-faint-foreground hover:text-foreground',
								)}
							>
								Hidden
							</button>
						</div>
					</div>

					<Button
						type="button"
						variant="secondary"
						size="sm"
						className="w-full"
						onClick={props.onReset}
					>
						Reset interactive state
					</Button>
				</div>
			</div>

			<div className="mt-auto rounded-lg border border-border-subtle bg-card/50 p-2.5 leading-relaxed text-faint-foreground">
				{SCREEN_NOTES[state.flow]}
			</div>
		</aside>
	);
}
