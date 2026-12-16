import {
	AgentSurfaceFrame,
	AgentSurfaceSlotAnchor,
	Button,
	IconTooltip,
	Input,
	InputGroup,
	InputGroupButton,
	Message,
	MessageContent,
	MessageScrollerItem,
	Textarea,
	useAgentSurfacePortalNode,
	useWorkbenchTier,
	type AgentSurfaceAnnouncement,
	type AgentSurfaceFloatingOrigin,
	type AgentSurfaceLocation,
	type AgentSurfaceOpenness,
	type SwitchboardDestination,
	type WorkbenchTier,
} from '@agent-collaboration/switchboard-ui';
import { ArrowUpIcon, PlusIcon, SparklesIcon } from 'lucide-react';
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

/** One ask and the agent's answer to it (the ask is absent for something the agent said itself). */
interface DemoAgentTurn {
	readonly id: number;
	readonly you: string | null;
	readonly agent: string;
}

/** The card the agent fills: a New workspace draft, with which fields it filled. */
interface DemoWorkspaceDraft {
	/** Which draft this is: a new one gets a new ID (and unfolds afresh); edits keep it. */
	readonly id: number;
	readonly name: string;
	readonly description: string;
	readonly nameFilledByAgent: boolean;
	readonly descriptionFilledByAgent: boolean;
}

export interface DemoAgentSurfaceOptions {
	readonly activeRoute: SwitchboardDestination;
	readonly initialLocation: AgentSurfaceLocation;
	readonly initialOpen: boolean;
	/** Fixes the viewport tier (the demo's simulated phone frame); omitted, the viewport decides. */
	readonly forcedTier?: WorkbenchTier;
	/** Creates the drafted workspace (the person pressed Create; the agent never does). */
	readonly onCreateWorkspace: (input: {
		readonly name: string;
		readonly description: string;
	}) => void;
	/** Narrows Boards to the threads waiting on the person and shows them. */
	readonly onShowNeedsYou: () => void;
	readonly onGoToApprovals: () => void;
	readonly onPrepareApproval: (prompt: string) => boolean;
}

/** What the shell needs from the agent surface: its trigger state, the draft chip and its slots. */
export interface DemoAgentSurface {
	readonly agentOpen: boolean;
	/** `New workspace` while a draft waits; the shell hides its chip while the agent is open. */
	readonly agentDraftLabel: string | null;
	readonly commandTriggerRef: RefObject<HTMLButtonElement | null>;
	/** The `⌘K` trigger: opens a folded surface, folds an open one. */
	readonly onOpenCommandBar: () => void;
	readonly onReopenAgentDraft: () => void;
	/** The surface's anchor in the pane (the page column or a Workbench's reader column). */
	readonly paneSlot: ReactNode;
	/** The anchor in the shell's dock column (from 1100px). */
	readonly dockSlot: ReactNode;
	readonly dockFolded: boolean;
	/** The anchor in the shell's floating layer (floating, or docked below 1100px). */
	readonly floatingSlot: ReactNode;
	/** The one surface, portalled into whichever slot holds its anchor; render it once. */
	readonly portal: ReactNode;
}

const DRAFT_TITLE = 'New workspace';

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The workspace name an ask implies: `called X`, `for the X`, else the staging build Macs. */
function guessWorkspaceName(ask: string): string {
	const named =
		/(?:called|named|call it)\s+(.+)$/iu.exec(ask) ??
		/for (?:the |our )?(.+?)(?:,|\.|$| and | with )/iu.exec(ask);
	const raw = (named?.[1] ?? 'staging build Macs').trim();
	return capitalize(raw).slice(0, 60);
}

function guessWorkspaceDescription(ask: string): string {
	const name = guessWorkspaceName(ask);
	const approvals = /approv/iu.test(ask) ? ' Approvals go to Avery.' : '';
	return `Workspace for the ${name.charAt(0).toLowerCase()}${name.slice(1)}.${approvals}`;
}

/** The quiet mark beside a value the agent set: an icon whose designed tooltip says so (Rule 4). */
function FilledByAgentMark(): ReactElement {
	return (
		<IconTooltip label="Filled by agent" side="top">
			<span role="img" aria-label="Filled by agent" className="inline-flex text-primary-text">
				<SparklesIcon className="size-3.5" aria-hidden="true" />
			</span>
		</IconTooltip>
	);
}

function DraftField(props: {
	readonly id: string;
	readonly label: string;
	readonly filledByAgent: boolean;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center justify-between">
				<label htmlFor={props.id} className="text-xs text-muted-foreground">
					{props.label}
				</label>
				{props.filledByAgent ? <FilledByAgentMark /> : null}
			</div>
			{props.children}
		</div>
	);
}

/** The New workspace card the agent fills and the person creates (the agent never creates it). */
function WorkspaceDraftCard(props: {
	readonly draft: DemoWorkspaceDraft;
	readonly onChange: (draft: DemoWorkspaceDraft) => void;
	readonly onCancel: () => void;
	readonly onCreate: () => void;
}): ReactElement {
	const { draft, onChange } = props;
	return (
		<div
			data-demo-workspace-draft=""
			data-sb-card-kind="createWorkspace"
			className="flex flex-col gap-3 rounded-xl border border-wb-border-selected bg-elevated px-4 py-3.5"
		>
			<div className="flex flex-col gap-0.5">
				<h3 className="text-sm font-bold text-foreground">{DRAFT_TITLE}</h3>
				<p className="text-xs text-faint-foreground">Organize machines, policies, and approvals.</p>
			</div>
			<DraftField id="demo-draft-name" label="Name" filledByAgent={draft.nameFilledByAgent}>
				<Input
					id="demo-draft-name"
					value={draft.name}
					onChange={(event): void => {
						onChange({ ...draft, name: event.target.value, nameFilledByAgent: false });
					}}
				/>
			</DraftField>
			<DraftField
				id="demo-draft-description"
				label="Description"
				filledByAgent={draft.descriptionFilledByAgent}
			>
				<Textarea
					id="demo-draft-description"
					rows={2}
					value={draft.description}
					onChange={(event): void => {
						onChange({
							...draft,
							description: event.target.value,
							descriptionFilledByAgent: false,
						});
					}}
				/>
			</DraftField>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-xs text-faint-foreground">The agent fills; you create.</span>
				<div className="ml-auto flex gap-2">
					<Button type="button" variant="secondary" size="sm" onClick={props.onCancel}>
						Cancel
					</Button>
					<Button type="button" size="sm" onClick={props.onCreate}>
						<PlusIcon className="size-3.5" aria-hidden="true" />
						<span>Create workspace</span>
					</Button>
				</div>
			</div>
		</div>
	);
}

/**
 * The exchange: each turn's ask under `You` and answer under `Agent`. The labels carry
 * `data-agent-who`, so a wide surface holding a card puts them on their own lines (Rule 9).
 */
function DemoExchange(props: { readonly turns: readonly DemoAgentTurn[] }): ReactElement {
	return (
		<>
			{props.turns.map((turn) => (
				<MessageScrollerItem key={turn.id} messageId={String(turn.id)}>
					<Message data-agent-turn="">
						<MessageContent>
							{turn.you === null ? null : (
								<p data-agent-you="" className="text-xs text-faint-foreground">
									<span data-agent-who="">You</span>
									{turn.you}
								</p>
							)}
							<p data-agent-says="" className="text-muted-foreground">
								<span data-agent-who="" className="text-primary-text">
									Agent
								</span>
								{turn.agent}
							</p>
						</MessageContent>
					</Message>
				</MessageScrollerItem>
			))}
		</>
	);
}

/**
 * The demo's live agent surface: the real `AgentSurfaceFrame`, portalled into one node that moves
 * between the shell's pane, dock and floating slots, driven by a scripted local agent (no network,
 * synthetic data). `⌘K` / `Ctrl+K` opens it; Escape folds it.
 */
export function useDemoAgentSurface(options: DemoAgentSurfaceOptions): DemoAgentSurface {
	const { onCreateWorkspace, onShowNeedsYou, onGoToApprovals } = options;
	const portalNode = useAgentSurfacePortalNode();
	const tier = useWorkbenchTier(options.forcedTier);
	const commandTriggerRef = useRef<HTMLButtonElement | null>(null);
	const nextTurnIdRef = useRef(1);
	const nextDraftIdRef = useRef(1);
	const [location, setLocation] = useState<AgentSurfaceLocation>(options.initialLocation);
	const [openness, setOpenness] = useState<AgentSurfaceOpenness>(
		options.initialOpen ? 'open' : 'folded',
	);
	const [floatingOrigin, setFloatingOrigin] = useState<AgentSurfaceFloatingOrigin | null>(null);
	const [ask, setAsk] = useState('');
	const [turns, setTurns] = useState<readonly DemoAgentTurn[]>([]);
	const [draft, setDraft] = useState<DemoWorkspaceDraft | null>(null);
	const [announcement, setAnnouncement] = useState<AgentSurfaceAnnouncement | null>(null);
	// Fold before the destination paints, keeping the portal, draft and unsent text mounted.
	const [previousRoute, setPreviousRoute] = useState(options.activeRoute);
	if (previousRoute !== options.activeRoute) {
		setPreviousRoute(options.activeRoute);
		if (location === 'pane' && openness === 'open') setOpenness('folded');
	}

	const open = useCallback((): void => {
		setOpenness('open');
	}, []);
	const fold = useCallback((): void => {
		setOpenness('folded');
	}, []);

	const announce = (text: string): void => {
		setAnnouncement((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
	};

	/** Records one turn; `fresh` starts the exchange over (an ask outside a draft stands alone). */
	const say = (you: string | null, agent: string, fresh: boolean): void => {
		const turn: DemoAgentTurn = { id: nextTurnIdRef.current, you, agent };
		nextTurnIdRef.current += 1;
		setTurns((previous) => (fresh ? [turn] : [...previous, turn]));
	};

	// ⌘K / Ctrl+K opens the surface (or, open, puts focus back in its input); Escape folds it,
	// unless a menu or dialog is open and takes the Escape for itself.
	useEffect(() => {
		function handleKeyDown(event: KeyboardEvent): void {
			const isCommandK =
				(event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k';
			if (isCommandK) {
				event.preventDefault();
				if (openness === 'folded') {
					setOpenness('open');
					return;
				}
				const input = portalNode?.querySelector('[data-agent-surface-autofocus]');
				if (input instanceof HTMLElement) input.focus();
				return;
			}
			if (event.key !== 'Escape' || openness !== 'open' || event.defaultPrevented) return;
			if (document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]') !== null) {
				return;
			}
			setOpenness('folded');
		}
		window.addEventListener('keydown', handleKeyDown);
		return (): void => {
			window.removeEventListener('keydown', handleKeyDown);
		};
	}, [openness, portalNode]);

	function handleAsk(raw: string): void {
		const text = raw.trim();
		if (text.length === 0) return;
		const lower = text.toLowerCase();
		setAsk('');
		if (/^(approve|admit)\b/u.test(lower)) {
			const prepared = options.onPrepareApproval(text);
			say(
				text,
				prepared
					? "Selected and prepared it. I don't approve for you — press Approve and confirm with your passkey."
					: "I couldn't find one matching waiting session approval.",
				draft === null,
			);
			if (prepared && tier === 'phone') fold();
			return;
		}
		if (draft !== null && !/new workspace|create/u.test(lower)) {
			const rename = /(?:call it|rename (?:it )?to|name it)\s+(.+)$/iu.exec(text);
			if (rename?.[1] !== undefined) {
				setDraft({ ...draft, name: rename[1].trim(), nameFilledByAgent: true });
				say(text, 'Renamed it. Anything else?', false);
				announce('Agent filled Name');
				return;
			}
			if (/macbook|mention|add/u.test(lower)) {
				const extra = /macbook/u.test(lower)
					? ' Includes the 2 MacBooks.'
					: ` ${text.replace(/^(?:also |and )?(?:mention|add)\s*/iu, '')}.`;
				setDraft({
					...draft,
					description: `${draft.description.trimEnd()}${extra}`,
					descriptionFilledByAgent: true,
				});
				say(text, 'Updated the description. Press Create when it looks right.', false);
				announce('Agent filled Description');
				return;
			}
		}
		if (/workspace|create/u.test(lower) && !/thread/u.test(lower)) {
			const draftId = nextDraftIdRef.current;
			nextDraftIdRef.current += 1;
			setDraft({
				id: draftId,
				name: guessWorkspaceName(text),
				description: guessWorkspaceDescription(text),
				nameFilledByAgent: true,
				descriptionFilledByAgent: true,
			});
			say(text, 'Filled the card. Anything to change? You press Create.', true);
			announce('Agent filled Name and Description');
			return;
		}
		if (/thread|board|inbox|waiting on me|needs? me|for me/u.test(lower)) {
			onShowNeedsYou();
			say(
				text,
				'The list now shows the threads waiting on you. Reset it from the list.',
				draft === null,
			);
			return;
		}
		if (/approv|pending|waiting/u.test(lower)) {
			onGoToApprovals();
			say(text, 'Here is what waits on you in Approvals. I don’t approve for you.', draft === null);
			return;
		}
		say(
			text,
			'I can draft a workspace, filter threads waiting on you, or open Approvals.',
			draft === null,
		);
	}

	const anchor = <AgentSurfaceSlotAnchor node={portalNode} />;
	const dockedColumn = location === 'docked' && tier === 'full';
	const selfPlaced = location === 'floating' || (location === 'docked' && tier !== 'full');

	const frame = (
		<AgentSurfaceFrame
			location={location}
			openness={openness}
			floatingOrigin={floatingOrigin}
			title={draft === null ? 'Agent · Ask anything' : `Agent · ${DRAFT_TITLE}`}
			foldedLine={draft === null ? 'Ask Switchboard · ⌘K' : `Draft waiting · ${DRAFT_TITLE} · ⌘K`}
			input={
				<form
					className="rounded-lg bg-input"
					onSubmit={(event): void => {
						event.preventDefault();
						handleAsk(ask);
					}}
				>
					<InputGroup variant="composer">
						<input
							aria-label="Ask the agent"
							data-agent-surface-autofocus=""
							autoComplete="off"
							value={ask}
							placeholder={
								draft === null
									? 'Ask, or tell me what to fill…'
									: 'Reply, or edit the card directly…'
							}
							className="min-w-0 flex-1 bg-transparent py-1.5 text-sm text-foreground outline-none placeholder:text-faint-foreground"
							onChange={(event): void => {
								setAsk(event.target.value);
							}}
						/>
						<IconTooltip label="Send" side="top">
							<InputGroupButton type="submit" size="icon-sm" aria-label="Send" variant="send">
								<ArrowUpIcon className="size-4" aria-hidden="true" />
							</InputGroupButton>
						</IconTooltip>
					</InputGroup>
				</form>
			}
			exchange={turns.length === 0 ? null : <DemoExchange turns={turns} />}
			card={
				draft === null ? null : (
					<WorkspaceDraftCard
						key={draft.id}
						draft={draft}
						onChange={setDraft}
						onCancel={(): void => {
							setDraft(null);
							say(null, 'Dropped the draft.', true);
						}}
						onCreate={(): void => {
							const name = draft.name.trim();
							if (name.length === 0) {
								say(null, 'It needs a name first.', false);
								return;
							}
							onCreateWorkspace({ name, description: draft.description.trim() });
							setDraft(null);
							say(null, `Created ${name}. It's at the top of Workspaces › Manage.`, true);
						}}
					/>
				)
			}
			announcement={announcement}
			onOpen={open}
			onFold={fold}
			onMove={setLocation}
			onFloatingOriginChange={setFloatingOrigin}
			returnFocusTarget={(): HTMLElement | null => commandTriggerRef.current}
			{...(options.forcedTier === undefined ? {} : { forcedTier: options.forcedTier })}
		/>
	);

	return {
		agentOpen: openness === 'open',
		agentDraftLabel: draft === null ? null : DRAFT_TITLE,
		commandTriggerRef,
		onOpenCommandBar: (): void => {
			setOpenness((current) => (current === 'open' ? 'folded' : 'open'));
		},
		onReopenAgentDraft: open,
		paneSlot: location === 'pane' ? anchor : null,
		dockSlot: dockedColumn ? anchor : null,
		dockFolded: openness === 'folded',
		floatingSlot: selfPlaced ? anchor : null,
		portal: portalNode === null ? null : createPortal(frame, portalNode),
	};
}
