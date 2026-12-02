import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import type { ActionHandler, Spec } from '@json-render/core';
import {
	ActionProvider,
	Renderer,
	StateProvider,
	useActions,
	VisibilityProvider,
	type ComponentRegistry,
} from '@json-render/react';
import { AlertCircleIcon, ArrowRightIcon, CommandIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

export type SpecValidationResult =
	| { readonly kind: 'valid'; readonly spec: Spec }
	| { readonly kind: 'rejected'; readonly issues: readonly string[] };

export interface RequestBarQuickChip {
	readonly id: string;
	readonly label: string;
	readonly onSelect: () => void;
}

export interface RequestBarProps {
	readonly activeSpec: Spec | null;
	readonly validateSpec: (candidate: unknown) => SpecValidationResult;
	readonly registry: ComponentRegistry;
	readonly actionHandlers: Readonly<Record<string, ActionHandler>>;
	readonly quickChips?: readonly RequestBarQuickChip[];
	readonly placeholder?: string;
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onSubmitPrompt: (prompt: string) => void;
}

/**
 * `ActionProvider` keeps the handler map it mounted with. Re-registering each new map through the
 * provider's own `registerHandler` makes a dispatched action reach the latest callbacks instead of
 * the props from the first render.
 */
function LatestActionHandlers(props: {
	readonly handlers: Readonly<Record<string, ActionHandler>>;
}): null {
	const { registerHandler } = useActions();
	useEffect(() => {
		for (const [actionName, handler] of Object.entries(props.handlers)) {
			registerHandler(actionName, handler);
		}
	}, [props.handlers, registerHandler]);
	return null;
}

export function RequestBar({
	activeSpec,
	validateSpec,
	registry,
	actionHandlers,
	quickChips = [],
	placeholder = 'Filter or ask Switchboard…',
	query,
	onQueryChange,
	onSubmitPrompt,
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

	const activeSpecValidation = useMemo(
		() => (activeSpec === null ? null : validateSpec(activeSpec)),
		[activeSpec, validateSpec],
	);

	const handleSubmit = (): void => {
		onSubmitPrompt(prompt);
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
						placeholder={placeholder}
						aria-label="Request Bar"
						className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-faint-foreground"
					/>
					{hasText ? (
						<div className="flex items-center gap-1.5">
							<Button
								type="button"
								variant="ghost-faint"
								size="icon-xs"
								aria-label="Clear filter"
								onClick={(): void => {
									setPrompt('');
								}}
							>
								<XIcon className="size-3.5" />
							</Button>
							<Button type="button" size="xs" onClick={handleSubmit}>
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
				{quickChips.length > 0 ? (
					<div className="flex flex-wrap items-center gap-1.5">
						{quickChips.map((chip) => (
							<Button
								key={chip.id}
								type="button"
								variant="chip"
								size="xs"
								shape="pill"
								onClick={chip.onSelect}
							>
								{chip.label}
							</Button>
						))}
					</div>
				) : null}
			</div>

			{activeSpecValidation?.kind === 'valid' ? (
				<StateProvider initialState={{}}>
					<VisibilityProvider>
						<ActionProvider handlers={actionHandlers}>
							<LatestActionHandlers handlers={actionHandlers} />
							<Renderer spec={activeSpecValidation.spec} registry={registry} />
						</ActionProvider>
					</VisibilityProvider>
				</StateProvider>
			) : null}
			{activeSpecValidation?.kind === 'rejected' ? (
				<Alert variant="destructive">
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
					<div>
						<AlertTitle>Switchboard could not show this response</AlertTitle>
						<AlertDescription>
							The composed view did not match the Switchboard catalog, so nothing from it was
							rendered.
						</AlertDescription>
					</div>
				</Alert>
			) : null}
		</div>
	);
}
