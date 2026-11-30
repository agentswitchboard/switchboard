import type { Spec } from '@json-render/core';
import { ActionProvider, Renderer, StateProvider, VisibilityProvider } from '@json-render/react';
import { CommandIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import {
	createSwitchboardRegistry,
	type SwitchboardComposerCallbacks,
} from '../registry/switchboard-registry';
import { Button } from '../ui/button';
import {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	type LocalComposerIntent,
} from './local-fast-search';

export interface RequestBarProps extends Omit<SwitchboardComposerCallbacks, 'onClear'> {
	readonly organizationName: string;
	readonly pendingApprovalCount: number;
	readonly activeSpec: Spec | null;
	readonly onSpecChange: (spec: Spec | null) => void;
	readonly onIntentTriggered?: (intent: LocalComposerIntent) => void;
}

export function RequestBar({
	organizationName,
	pendingApprovalCount,
	activeSpec,
	onSpecChange,
	onIntentTriggered,
	onClarify,
	onDiscardProposal,
	onSubmitWorkspace,
}: RequestBarProps): ReactElement {
	const [prompt, setPrompt] = useState('');
	const inputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				inputRef.current?.focus();
			}
		};
		window.addEventListener('keydown', onKeyDown);
		return (): void => {
			window.removeEventListener('keydown', onKeyDown);
		};
	}, []);

	const { registry } = useMemo(
		() =>
			createSwitchboardRegistry({
				onClear: (): void => {
					onSpecChange(null);
				},
				onClarify,
				onDiscardProposal,
				onSubmitWorkspace,
			}),
		[onClarify, onDiscardProposal, onSpecChange, onSubmitWorkspace],
	);

	const runIntent = (intent: LocalComposerIntent): void => {
		onIntentTriggered?.(intent);
		onSpecChange(
			buildLocalComposedSpec(intent, {
				organizationName,
				pendingApprovalCount,
			}),
		);
	};

	const handleSubmit = (): void => {
		const intent = matchPromptToLocalIntent(prompt);
		runIntent(intent);
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-2.5 rounded-xl border border-border bg-input p-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
				<div className="flex items-center gap-2.5">
					<CommandIcon className="size-4 shrink-0 text-primary-text" aria-hidden="true" />
					<input
						ref={inputRef}
						type="text"
						value={prompt}
						onChange={(event): void => {
							setPrompt(event.target.value);
						}}
						onKeyDown={(event): void => {
							if (event.key === 'Enter') {
								event.preventDefault();
								handleSubmit();
							}
						}}
						placeholder="Ask Switchboard to show, create, or inspect…"
						aria-label="Request Bar"
						className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-faint-foreground"
					/>
					<kbd className="hidden rounded border border-border-subtle bg-accent/60 px-1.5 py-0.5 font-mono text-xs text-faint-foreground sm:inline">
						⌘K
					</kbd>
					<Button type="button" size="sm" onClick={handleSubmit}>
						Go
					</Button>
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-7 rounded-full border border-border-subtle bg-card/60 px-2.5 text-xs"
						onClick={(): void => {
							runIntent('show-approvals');
						}}
					>
						Pending approvals
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-7 rounded-full border border-border-subtle bg-card/60 px-2.5 text-xs"
						onClick={(): void => {
							runIntent('propose-workspace');
						}}
					>
						Create workspace
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-7 rounded-full border border-border-subtle bg-card/60 px-2.5 text-xs"
						onClick={(): void => {
							runIntent('clarify-machines');
						}}
					>
						Connect a Mac
					</Button>
				</div>
			</div>

			{activeSpec !== null ? (
				<StateProvider initialState={{}}>
					<VisibilityProvider>
						<ActionProvider handlers={{}}>
							<Renderer spec={activeSpec} registry={registry} />
						</ActionProvider>
					</VisibilityProvider>
				</StateProvider>
			) : null}
		</div>
	);
}
