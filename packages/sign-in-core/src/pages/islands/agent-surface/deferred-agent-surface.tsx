/** @jsxImportSource react */
import * as React from 'react';

import type { AgentSurfaceHostProps } from './agent-surface-host';
import type { AgentSurfaceShellSlots } from './agent-surface-slots';
import {
	AgentSurfaceWorkbenchBridgeProvider,
	type AgentSurfaceWorkbenchSlots,
} from './agent-surface-workbench-bridge';

const LazyAgentSurfaceHost = React.lazy(async () => {
	const { AgentSurfaceHost } = await import('./agent-surface-host');
	return { default: AgentSurfaceHost };
});

export type DeferredTaskMemory = NonNullable<AgentSurfaceHostProps['taskMemory']>;

interface DeferredAgentSurfaceProps extends Pick<
	AgentSurfaceHostProps,
	| 'navigation'
	| 'centralWaitingCount'
	| 'knownPasskeys'
	| 'knownWorkspaces'
	| 'passkeyPorts'
	| 'personLink'
	| 'onCommitCreateWorkspace'
	| 'taskMemory'
	| 'onMemoryReady'
> {
	readonly children: (slots: AgentSurfaceShellSlots) => React.ReactNode;
}

/** The page owns its place in the tree for the entire visit. Only its agent slots change. */
export function DeferredAgentSurface({
	children,
	...host
}: DeferredAgentSurfaceProps): React.ReactElement {
	const commandTriggerRef = React.useRef<HTMLButtonElement | null>(null);
	const [activation, setActivation] = React.useState<{
		readonly opener: HTMLElement | null;
	} | null>(null);
	const [agentSlots, setAgentSlots] = React.useState<AgentSurfaceShellSlots | null>(null);
	const [workbenchSlots, setWorkbenchSlots] = React.useState<AgentSurfaceWorkbenchSlots>({});
	const [workbenchPages, setWorkbenchPages] = React.useState(0);
	const registerWorkbenchPage = React.useCallback((): (() => void) => {
		setWorkbenchPages((count) => count + 1);
		return (): void => setWorkbenchPages((count) => count - 1);
	}, []);
	const openDeferredAgent = React.useCallback((element: Element | null): void => {
		const opener = element instanceof HTMLElement && element !== document.body ? element : null;
		setActivation((previous) => previous ?? { opener });
	}, []);

	React.useLayoutEffect(() => {
		if (activation !== null) return undefined;
		function handleShortcut(event: KeyboardEvent): void {
			if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'k')
				return;
			event.preventDefault();
			event.stopPropagation();
			openDeferredAgent(document.activeElement);
		}
		window.addEventListener('keydown', handleShortcut, true);
		return (): void => window.removeEventListener('keydown', handleShortcut, true);
	}, [activation, openDeferredAgent]);

	return (
		<AgentSurfaceWorkbenchBridgeProvider
			registerWorkbenchPage={registerWorkbenchPage}
			slots={workbenchSlots}
		>
			{children(
				agentSlots ?? {
					commandTriggerRef,
					agentOpen: false,
					onOpenCommandBar: (): void => openDeferredAgent(document.activeElement),
				},
			)}
			{activation !== null ? (
				<React.Suspense fallback={null}>
					<LazyAgentSurfaceHost
						{...host}
						initialOpen
						initialOpener={activation.opener}
						workbenchPageShowing={workbenchPages > 0}
						onShellSlotsChange={setAgentSlots}
						onWorkbenchSlotsChange={setWorkbenchSlots}
					/>
				</React.Suspense>
			) : null}
		</AgentSurfaceWorkbenchBridgeProvider>
	);
}
