import type { Spec } from '@json-render/core';
import { ActionProvider, Renderer, StateProvider, VisibilityProvider } from '@json-render/react';
import { ArrowRightIcon, CommandIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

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
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onSpecChange: (spec: Spec | null) => void;
	readonly onIntentTriggered?: (intent: LocalComposerIntent) => void;
}

export function RequestBar({
	organizationName,
	pendingApprovalCount,
	activeSpec,
	query,
	onQueryChange,
	onSpecChange,
	onIntentTriggered,
	onClarify,
	onDiscardProposal,
	onSubmitWorkspace,
}: RequestBarProps): ReactElement {
	const [internalPrompt, setInternalPrompt] = useState('');
	const prompt = query ?? internalPrompt;
	const setPrompt = useCallback(
		(next: string): void => {
			setInternalPrompt(next);
			onQueryChange?.(next);
		},
		[onQueryChange],
	);
	const inputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				inputRef.current?.focus();
			}
			if (event.key === 'Escape' && document.activeElement === inputRef.current) {
				setPrompt('');
				inputRef.current?.blur();
			}
		};
		window.addEventListener('keydown', onKeyDown);
		return (): void => {
			window.removeEventListener('keydown', onKeyDown);
		};
	}, [setPrompt]);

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

	const hasText = prompt.trim().length > 0;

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
						placeholder="Filter approvals or ask Switchboard…"
						aria-label="Request Bar"
						className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-faint-foreground"
					/>
					{hasText ? (
						<div className="flex items-center gap-1.5">
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label="Clear filter"
								className="size-7 text-faint-foreground hover:text-foreground"
								onClick={(): void => {
									setPrompt('');
								}}
							>
								<XIcon className="size-3.5" />
							</Button>
							<Button type="button" size="sm" className="h-7 px-2.5 text-xs" onClick={handleSubmit}>
								<span>Ask</span>
								<ArrowRightIcon className="size-3" />
							</Button>
						</div>
					) : (
						<kbd className="hidden h-7 items-center rounded-md border border-border-subtle bg-accent/55 px-2 font-mono text-xs text-faint-foreground sm:inline-flex">
							⌘K
						</kbd>
					)}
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
