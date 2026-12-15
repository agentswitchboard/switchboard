/** @jsxImportSource react */
import {
	lazy,
	useRef,
	useState,
	useCallback,
	useSyncExternalStore,
	Suspense,
	type ReactNode,
	type ReactElement,
} from 'react';

import { noSnapshot } from '../island-subscriptions';
import type { AgentSurfaceHostProps } from './agent-surface-host';
import type { AgentSurfaceShellSlots } from './agent-surface-slots';
import {
	AgentSurfaceWorkbenchBridgeProvider,
	type AgentSurfaceWorkbenchSlots,
} from './agent-surface-workbench-bridge';

const LazyAgentSurfaceHost = lazy(async () => {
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
	| 'taskMemory'
	| 'onMemoryReady'
	| 'onNavigate'
> {
	readonly children: (slots: AgentSurfaceShellSlots) => ReactNode;
}

/** The page owns its place in the tree for the entire visit. Only its agent slots change. */
export function DeferredAgentSurface({
	children,
	...host
}: DeferredAgentSurfaceProps): ReactElement {
	const commandTriggerRef = useRef<HTMLButtonElement | null>(null);
	const [activation, setActivation] = useState<{
		readonly opener: HTMLElement | null;
	} | null>(null);
	const [agentSlots, setAgentSlots] = useState<AgentSurfaceShellSlots | null>(null);
	const [workbenchSlots, setWorkbenchSlots] = useState<AgentSurfaceWorkbenchSlots>({});
	const [workbenchPages, setWorkbenchPages] = useState(0);
	const registerWorkbenchPage = useCallback((): (() => void) => {
		setWorkbenchPages((count) => count + 1);
		return (): void => setWorkbenchPages((count) => count - 1);
	}, []);
	const openDeferredAgent = useCallback((element: Element | null): void => {
		const opener = element instanceof HTMLElement && element !== document.body ? element : null;
		setActivation((previous) => previous ?? { opener });
	}, []);

	const subscribeShortcut = useCallback(() => {
		if (activation !== null) return () => {};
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
	useSyncExternalStore(subscribeShortcut, noSnapshot, noSnapshot);

	return (
		<AgentSurfaceWorkbenchBridgeProvider
			registerWorkbenchPage={registerWorkbenchPage}
			slots={workbenchSlots}
		>
			{children(
				agentSlots ?? {
					commandTriggerRef,
					agentOpen: false,
					onOpenCommandBar: (): void =>
						openDeferredAgent(commandTriggerRef.current ?? document.activeElement),
				},
			)}
			{activation !== null ? (
				<Suspense fallback={null}>
					<LazyAgentSurfaceHost
						{...host}
						initialOpen
						initialOpener={activation.opener}
						workbenchPageShowing={workbenchPages > 0}
						onShellSlotsChange={setAgentSlots}
						onWorkbenchSlotsChange={setWorkbenchSlots}
					/>
				</Suspense>
			) : null}
		</AgentSurfaceWorkbenchBridgeProvider>
	);
}
