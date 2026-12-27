import {
	createAgentSurfacePlacementStore,
	type AgentSurfacePlacement,
} from '@agent-collaboration/switchboard-genui/agent-surface-placement';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { useWorkbenchTier, type WorkbenchTier } from '@agent-collaboration/switchboard-ui/shell';
import {
	agentSheetViewportAttributes,
	quantizeAgentSurfaceOriginPercent,
	resolveAgentSurfacePresentation,
	surfaceChromeClassName,
	useVisualViewportBottomInset,
} from '@agent-collaboration/switchboard-ui/ui/agent-surface-chrome';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { ArrowUpIcon, SparklesIcon, XIcon, SquareMinusIcon } from 'lucide-react';
import {
	useRef,
	useState,
	useCallback,
	useSyncExternalStore,
	Suspense,
	type ReactNode,
	type ReactElement,
	type RefObject,
} from 'react';
import { flushSync } from 'react-dom';

import { noSnapshot } from '../island-subscriptions';
import { browserAgentSurfaceStorage } from './agent-surface-browser-storage';
import type { AgentSurfaceHost, AgentSurfaceHostProps } from './agent-surface-host';
import {
	firstVisibleAgentTrigger,
	resolveAgentSurfaceSlots,
	type AgentSurfaceShellSlots,
} from './agent-surface-slots';
import {
	AgentSurfaceWorkbenchBridgeProvider,
	type AgentSurfaceWorkbenchSlots,
} from './agent-surface-workbench-bridge';
import { AgentWorkingGlyph } from './agent-working-glyph';
import { usePublishedAgentSelection } from './use-agent-location';

type HostModule = { default: typeof AgentSurfaceHost };
let hostPromise: Promise<HostModule> | undefined;
function loadAgentSurfaceHost(): Promise<HostModule> {
	return (hostPromise ??= import('./agent-surface-host')
		.then(({ AgentSurfaceHost }) => ({
			default: AgentSurfaceHost,
		}))
		.catch((error: unknown) => {
			// Retry preloads and fresh lazy mounts; an existing React.lazy retains its rejection.
			hostPromise = undefined;
			throw error;
		}));
}

export type DeferredTaskMemory = NonNullable<AgentSurfaceHostProps['taskMemory']>;

interface DeferredAgentSurfaceProps extends Pick<
	AgentSurfaceHostProps,
	| 'navigation'
	| 'onSendAsk'
	| 'knownPasskeys'
	| 'knownWorkspaces'
	| 'passkeyPorts'
	| 'personLink'
	| 'taskMemory'
	| 'onMemoryReady'
	| 'onNavigate'
> {
	readonly loadHost?: () => Promise<HostModule>;
	readonly children: (slots: AgentSurfaceShellSlots) => ReactNode;
}

interface Activation {
	readonly opener: HTMLElement | null;
	readonly placement: AgentSurfacePlacement;
	readonly folded: boolean;
}

function DeferredAgentAskShell(props: {
	readonly placement: AgentSurfacePlacement;
	readonly tier: WorkbenchTier;
	readonly inputRef: RefObject<HTMLInputElement | null>;
	readonly text: string;
	readonly change: (text: string) => void;
	readonly fold: () => void;
	readonly submit: () => void;
	readonly pending: boolean;
}): ReactElement {
	const { inputRef, text } = props;
	const { location, floatingOrigin } = props.placement;
	const presentation = resolveAgentSurfacePresentation(location, 'open', props.tier);
	const origin = presentation === 'floating' ? floatingOrigin : null;
	const keyboardViewport = useVisualViewportBottomInset();
	return (
		<section
			aria-label="Switchboard agent"
			data-agent-surface=""
			data-agent-location={location}
			data-agent-openness="open"
			data-agent-presentation={presentation}
			data-agent-tier={props.tier}
			data-agent-x={origin && quantizeAgentSurfaceOriginPercent(origin.xPercent)}
			data-agent-y={origin && quantizeAgentSurfaceOriginPercent(origin.yPercent)}
			{...agentSheetViewportAttributes(presentation, keyboardViewport)}
			className={surfaceChromeClassName(presentation)}
		>
			<div
				data-agent-header=""
				className="flex shrink-0 items-center gap-2.5 border-b border-wb-border py-2 pr-2.5 pl-3 text-sm font-bold"
			>
				<span
					aria-hidden="true"
					className="grid size-agent-spark shrink-0 place-items-center rounded-full border border-wb-border-selected bg-primary-tint text-primary-text"
				>
					<SparklesIcon className="size-3" />
				</span>
				<span
					data-agent-title=""
					className={
						props.tier === 'phone'
							? 'flex h-phone-input items-center'
							: 'flex h-agent-control items-center'
					}
				>
					Agent · Ask anything
				</span>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					className="ml-auto"
					phoneHitbox
					aria-label="Minimize"
					aria-keyshortcuts="Escape"
					data-agent-control="minimize"
					onClick={props.fold}
				>
					{props.tier === 'phone' ? (
						<XIcon aria-hidden="true" />
					) : (
						<SquareMinusIcon aria-hidden="true" />
					)}
				</Button>
			</div>
			<div className="px-3 pt-2.5 pb-3">
				<div data-agent-talk="">
					<div data-agent-input-slot="" className="flex flex-col gap-1.5">
						<div
							data-agent-ask-row=""
							className="flex min-w-0 items-center gap-2 rounded-lg border border-border-strong bg-input p-1 pl-3 focus-within:border-wb-border-selected"
						>
							<Input
								ref={inputRef}
								data-agent-surface-autofocus=""
								enterKeyHint="send"
								aria-label="Ask Switchboard"
								placeholder="Ask, or tell me what to fill…"
								maxLength={600}
								value={text}
								readOnly={props.pending}
								// The host reads the final DOM value before focus moves. A blur-time
								// change must not commit another draft while neither input has focus.
								onInput={(event): void => props.change(event.currentTarget.value)}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing) return;
									if (event.key === 'Escape' || event.key === 'Enter') {
										event.preventDefault();
										if (event.key === 'Escape') props.fold();
										else props.submit();
									}
								}}
							/>
							<Button
								type="button"
								shape="pill"
								phoneHitbox
								size="icon-xs"
								aria-label={props.pending ? 'Agent is thinking' : 'Send message'}
								disabled={props.pending || !text.trim()}
								onMouseDown={(event) => event.preventDefault()}
								onClick={props.submit}
							>
								{props.pending ? <AgentWorkingGlyph /> : <ArrowUpIcon aria-hidden="true" />}
							</Button>
						</div>
						{text.length > 0 ? (
							<span className="self-end text-xs text-muted-foreground">{text.length} / 600</span>
						) : null}
					</div>
					{/* Reserve the quick-action row so a bottom-anchored sheet keeps its input in place. */}
					<div aria-hidden="true" className="h-7" />
				</div>
			</div>
		</section>
	);
}

// Keep the focused input at child index one until the connected portal takes focus.
function mergeSlot(anchor: ReactNode, boot: ReactNode): ReactNode {
	return anchor || boot ? (
		<>
			{anchor ?? null}
			{boot ?? null}
		</>
	) : undefined;
}

/** The page stays mounted while the ask box hands its draft and focus to the lazy host. */
export function DeferredAgentSurface({
	children,
	loadHost = loadAgentSurfaceHost,
	...host
}: DeferredAgentSurfaceProps): ReactElement {
	const [LazyAgentSurfaceHost] = useState(() => lazyChunk(loadHost));
	const tier = useWorkbenchTier(undefined);
	const agentHasSelection = usePublishedAgentSelection();
	const {
		personId,
		activeOrganization: { organizationId },
	} = host.navigation;
	const commandTriggerRef = useRef<HTMLButtonElement | null>(null);
	const eagerInputRef = useRef<HTMLInputElement | null>(null);
	const [activation, setActivation] = useState<Activation | null>(null);
	const [bootDraftText, setBootDraftText] = useState('');
	const [pending, setPending] = useState(false);
	const pendingSubmitRef = useRef<string | null>(null);
	const takeInitialSubmit = useCallback((): string | null => {
		const text = pendingSubmitRef.current;
		pendingSubmitRef.current = null;
		return text;
	}, []);
	const [retired, setRetired] = useState(false);
	const retireBootShell = useCallback((): void => {
		setRetired(true);
		setBootDraftText('');
	}, []);
	const [hostSlots, setHostSlots] = useState<AgentSurfaceShellSlots | null>(null);
	const hostSlotsRef = useRef<AgentSurfaceShellSlots | null>(null);
	const publishShell = useCallback(
		(slots: AgentSurfaceShellSlots): void => {
			hostSlotsRef.current = slots;
			setHostSlots(slots);
			if (activation?.folded) retireBootShell();
		},
		[activation, retireBootShell],
	);
	const [workbenchSlots, setWorkbenchSlots] = useState<AgentSurfaceWorkbenchSlots>({});
	const [workbenchPages, setWorkbenchPages] = useState(0);
	const registerWorkbenchPage = useCallback((): (() => void) => {
		setWorkbenchPages((count) => count + 1);
		return (): void => setWorkbenchPages((count) => count - 1);
	}, []);

	const openDeferredAgent = useCallback(
		(element: Element | null): void => {
			const placement =
				activation?.placement ??
				createAgentSurfacePlacementStore({
					storage: personId === undefined ? null : browserAgentSurfaceStorage(),
					personId: personId ?? 'anon',
					organizationId,
				}).load();
			const opener = element instanceof HTMLElement && element !== document.body ? element : null;
			flushSync(() =>
				setActivation((previous) =>
					previous && !previous.folded ? previous : { opener, placement, folded: false },
				),
			);
			eagerInputRef.current?.focus({ preventScroll: true });
		},
		[activation, personId, organizationId],
	);

	const subscribeShortcut = useCallback(() => {
		if (hostSlots !== null) return () => {};
		function handleShortcut(event: KeyboardEvent): void {
			if (
				hostSlotsRef.current !== null ||
				!(event.metaKey || event.ctrlKey) ||
				event.altKey ||
				event.key.toLowerCase() !== 'k'
			)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			openDeferredAgent(document.activeElement);
		}
		window.addEventListener('keydown', handleShortcut, true);
		return (): void => window.removeEventListener('keydown', handleShortcut, true);
	}, [hostSlots, openDeferredAgent]);
	useSyncExternalStore(subscribeShortcut, noSnapshot, noSnapshot);

	function fold(): void {
		if (!activation) return;
		setActivation({ ...activation, folded: true });
		(activation.opener ?? firstVisibleAgentTrigger())?.focus();
	}
	function submit(): void {
		if (!bootDraftText.trim() || pendingSubmitRef.current !== null) return;
		pendingSubmitRef.current = bootDraftText;
		setPending(true);
	}
	const bootPhase =
		activation === null
			? 'idle'
			: retired
				? 'retired'
				: hostSlots === null
					? 'active'
					: 'handing-off';
	const boot =
		activation && !activation.folded && (bootPhase === 'active' || bootPhase === 'handing-off')
			? resolveAgentSurfaceSlots({
					location: activation.placement.location,
					folded: false,
					tier,
					workbenchPageShowing: workbenchPages > 0,
					anchor: (
						<DeferredAgentAskShell
							key="agent-boot-shell"
							placement={activation.placement}
							tier={tier}
							text={bootDraftText}
							change={setBootDraftText}
							inputRef={eagerInputRef}
							fold={fold}
							submit={submit}
							pending={pending}
						/>
					),
				})
			: null;
	const shell = hostSlots ?? {
		...boot?.shell,
		commandTriggerRef,
		agentOpen: boot !== null,
		onPrepareCommandBar: (): void => {
			void loadHost().catch(() => undefined);
		},
		onOpenCommandBar: (): void =>
			boot ? fold() : openDeferredAgent(firstVisibleAgentTrigger() ?? document.activeElement),
	};
	return (
		<AgentSurfaceWorkbenchBridgeProvider
			registerWorkbenchPage={registerWorkbenchPage}
			slots={{
				...boot?.workbench,
				...workbenchSlots,
				paneSlot: mergeSlot(workbenchSlots.paneSlot, boot?.workbench.paneSlot),
				dockOverrideSlot: mergeSlot(
					workbenchSlots.dockOverrideSlot,
					boot?.workbench.dockOverrideSlot,
				),
			}}
		>
			{children({
				...shell,
				agentHasSelection,
				agentPaneSlot: mergeSlot(hostSlots?.agentPaneSlot, boot?.shell.agentPaneSlot),
				agentDockSlot: mergeSlot(hostSlots?.agentDockSlot, boot?.shell.agentDockSlot),
				agentFloatingSlot: mergeSlot(hostSlots?.agentFloatingSlot, boot?.shell.agentFloatingSlot),
			})}
			{activation !== null ? (
				<ChunkErrorBoundary onRetry={LazyAgentSurfaceHost.retry}>
					<Suspense
						fallback={
							<span role="status" className="sr-only">
								Loading agent…
							</span>
						}
					>
						<LazyAgentSurfaceHost
							{...host}
							initialOpen={!activation.folded && !retired}
							initialOpener={activation.opener}
							initialInputText={retired ? '' : bootDraftText}
							takeInitialSubmit={takeInitialSubmit}
							bootInputRef={eagerInputRef}
							onBootShellRetired={retireBootShell}
							workbenchPageShowing={workbenchPages > 0}
							onShellSlotsChange={publishShell}
							onWorkbenchSlotsChange={setWorkbenchSlots}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null}
		</AgentSurfaceWorkbenchBridgeProvider>
	);
}
