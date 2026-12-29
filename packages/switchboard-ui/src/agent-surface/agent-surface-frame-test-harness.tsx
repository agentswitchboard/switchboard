import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { SwitchboardShell } from '../shell/switchboard-shell';
import { useWorkbenchTier } from '../shell/workbench-tier';
import { MessageScrollerItem } from '../ui/message-scroller';
import { AgentSurfaceFrame, type AgentSurfaceAnnouncement } from './agent-surface-frame';
import type {
	AgentSurfaceFloatingOrigin,
	AgentSurfaceLocation,
	AgentSurfaceOpenness,
} from './agent-surface-layout';
import { AgentSurfaceSlotAnchor, useAgentSurfacePortalNode } from './agent-surface-portal';

function renderTurn(index: number, replyText: string): ReactElement {
	const messageId = String(index + 1);
	return (
		<MessageScrollerItem key={messageId} messageId={messageId}>
			<p data-agent-turn="">
				new workspace for the staging Macs {messageId}
				{replyText}
			</p>
		</MessageScrollerItem>
	);
}

export interface AgentSurfaceFrameHarnessProps {
	readonly initialLocation?: AgentSurfaceLocation;
	readonly announcement?: AgentSurfaceAnnouncement | null;
	/** Widens the page column past 900px, so the open pane island has room for its card split. */
	readonly wideContent?: boolean;
	/** Renders the card draft (default); `false` leaves the surface with no card. */
	readonly withCard?: boolean;
	readonly quickActions?: ReactNode;
	/** Zero turns leaves the frame without an exchange. */
	readonly turnCount?: number;
	/** Text streaming into the last mounted turn. */
	readonly replyText?: string;
}

/**
 * A signed-in page with the agent surface placed the way the host places it: one frame portalled
 * into one element that moves between the shell's pane, dock and floating slots.
 */
export function AgentSurfaceFrameHarness(props: AgentSurfaceFrameHarnessProps): ReactElement {
	const turnCount = props.turnCount ?? 1;
	const portalNode = useAgentSurfacePortalNode();
	const tier = useWorkbenchTier(undefined);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const [location, setLocation] = useState<AgentSurfaceLocation>(props.initialLocation ?? 'pane');
	const [openness, setOpenness] = useState<AgentSurfaceOpenness>('folded');
	const [origin, setOrigin] = useState<AgentSurfaceFloatingOrigin | null>(null);
	const [pageClicks, setPageClicks] = useState(0);

	const anchor = <AgentSurfaceSlotAnchor node={portalNode} />;
	const dockedColumn = location === 'docked' && tier === 'full';
	const selfPlaced = location === 'floating' || (location === 'docked' && tier !== 'full');

	return (
		<>
			<SwitchboardShell
				organizationName="North Organization"
				activeRoute="approvals"
				account={{ name: 'Avery', email: 'avery@example.invalid', roleLabel: 'Owner' }}
				onSelectRoute={(): void => {}}
				onSignOut={(): void => {}}
				onOpenCommandBar={(): void => {
					setOpenness((current) => (current === 'open' ? 'folded' : 'open'));
				}}
				agentOpen={openness === 'open'}
				agentDraftLabel="New workspace"
				commandTriggerRef={triggerRef}
				{...(props.wideContent === true ? { wideContent: true } : {})}
				{...(location === 'pane' ? { agentPaneSlot: anchor } : {})}
				{...(dockedColumn ? { agentDockSlot: anchor, agentDockFolded: openness === 'folded' } : {})}
				{...(selfPlaced ? { agentFloatingSlot: anchor } : {})}
			>
				<button
					type="button"
					onClick={(): void => {
						setPageClicks((count) => count + 1);
					}}
				>
					Open approval
				</button>
				<output data-test-page-clicks="">{pageClicks}</output>
			</SwitchboardShell>
			<div aria-hidden="true" data-test-drop-corner="" className="fixed right-0 bottom-0 size-2" />
			{portalNode === null
				? null
				: createPortal(
						<AgentSurfaceFrame
							location={location}
							openness={openness}
							floatingOrigin={origin}
							foldedLine="Draft waiting · New workspace · ⌘K"
							input={
								<input
									aria-label="Ask Switchboard"
									data-agent-surface-autofocus=""
									className="h-9 rounded-md border border-border bg-input px-3 text-sm"
								/>
							}
							quickActions={props.quickActions}
							exchange={
								turnCount === 0
									? null
									: Array.from(
											{ length: turnCount },
											(_value: unknown, index: number): ReactElement =>
												renderTurn(index, index === turnCount - 1 ? (props.replyText ?? '') : ''),
										)
							}
							card={
								props.withCard === false ? null : (
									<div className="flex flex-col gap-2">
										<label className="flex flex-col gap-1 text-xs">
											Name
											<input defaultValue="staging-macs" className="h-8 rounded-md border px-2" />
										</label>
										<label className="flex flex-col gap-1 text-xs">
											Description
											<input defaultValue="Mac runners" className="h-8 rounded-md border px-2" />
										</label>
										<button type="button">Create</button>
									</div>
								)
							}
							announcement={props.announcement ?? null}
							onOpen={(): void => {
								setOpenness('open');
							}}
							onFold={(): void => {
								setOpenness('folded');
							}}
							onMove={setLocation}
							onFloatingOriginChange={setOrigin}
							returnFocusTarget={(): HTMLElement | null =>
								[...document.querySelectorAll<HTMLElement>('[data-sb-agent-trigger]')].find(
									(trigger) => trigger.getClientRects().length > 0,
								) ?? null
							}
						/>,
						portalNode,
					)}
		</>
	);
}
