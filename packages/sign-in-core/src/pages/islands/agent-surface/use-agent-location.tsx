/** @jsxImportSource react */
import type {
	AgentLocationContext,
	KnownThreadSummary,
	KnownLiveAgentSummary,
	ComposerDestination,
	SwitchboardCardKindId,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import type { SwitchboardComposerCallbacks } from '@agent-collaboration/switchboard-auth-ui/registry';
import type { TaskStreamViewAction } from '@agent-collaboration/switchboard-genui';
import {
	createContext,
	useState,
	useContext,
	useCallback,
	useMemo,
	useSyncExternalStore,
	type ReactNode,
	type ReactElement,
} from 'react';

import { usePublishedValue } from '../island-subscriptions';

export type AgentViewAction = TaskStreamViewAction<ComposerDestination>;
export interface AgentLocationInput extends Omit<
	AgentLocationContext,
	'knownThreads' | 'knownLiveAgents'
> {
	readonly knownThreads?: readonly KnownThreadSummary[];
	readonly knownLiveAgents?: readonly KnownLiveAgentSummary[];
}

type BoardPublication = Pick<
	SwitchboardComposerCallbacks,
	| 'boardThreads'
	| 'unreadThreadIds'
	| 'liveAgents'
	| 'onSelectBoardThread'
	| 'onReplyOnBoard'
	| 'onNudgeAgent'
>;
interface ClientLocation extends BoardPublication {
	readonly onViewAction?: (action: AgentViewAction) => void;
}
export interface PublishedAgentLocation extends AgentLocationContext, ClientLocation {}
export type PublishedAgentLocationInput = AgentLocationInput & ClientLocation;

export interface AgentSetFilter {
	readonly label: string;
	readonly reset: () => void;
}

function publishedItem(item: AgentLocationContext['selection']): AgentLocationContext['selection'] {
	if (
		!item ||
		typeof item.itemId !== 'string' ||
		!item.itemId.trim() ||
		item.itemId.length > 200 ||
		typeof item.itemKind !== 'string' ||
		!item.itemKind.trim() ||
		item.itemKind.length > 40 ||
		typeof item.title !== 'string'
	)
		return null;
	return { itemKind: item.itemKind, itemId: item.itemId, title: item.title.slice(0, 120) };
}

// Keep page publication independent of the lazy catalog. The request parser checks the wire.
const destinations = {
	approvals: true,
	workspaces: true,
	people: true,
	security: true,
} satisfies Record<ComposerDestination, true>;
const cardKinds = {
	createWorkspace: true,
	removePasskey: true,
	approvalDecision: true,
} satisfies Record<SwitchboardCardKindId, true>;

function validBoardId(id: string): boolean {
	return typeof id === 'string' && id.length <= 128 && id.trim().length > 0;
}

function publishedThreads(items: readonly KnownThreadSummary[]): KnownThreadSummary[] {
	const threads = new Map<string, KnownThreadSummary>();
	for (const item of items) {
		if (!item) continue;
		const { threadId, workspaceId, title, state } = item;
		if (
			!validBoardId(threadId) ||
			!validBoardId(workspaceId) ||
			threads.has(threadId) ||
			typeof title !== 'string' ||
			!title.trim() ||
			(state !== 'active' && state !== 'archived')
		)
			continue;
		threads.set(threadId, { threadId, workspaceId, title: title.slice(0, 120), state });
		if (threads.size === 50) break;
	}
	return [...threads.values()];
}

function publishedAgents(items: readonly KnownLiveAgentSummary[]): KnownLiveAgentSummary[] {
	const agents = new Map<string, KnownLiveAgentSummary>();
	for (const item of items) {
		if (!item) continue;
		const { actorId, workspaceId, displayName, machineId, liveness } = item;
		if (
			!validBoardId(actorId) ||
			!validBoardId(workspaceId) ||
			!validBoardId(machineId) ||
			agents.has(actorId) ||
			typeof displayName !== 'string' ||
			!displayName.trim() ||
			(liveness !== 'active' && liveness !== 'idle' && liveness !== 'offline')
		)
			continue;
		agents.set(actorId, {
			actorId,
			workspaceId,
			displayName: displayName.slice(0, 120),
			machineId,
			liveness,
		});
		if (agents.size === 50) break;
	}
	return [...agents.values()];
}

export function publicAgentLocation(input: AgentLocationInput): AgentLocationContext {
	const { page, selection, listFilter, visibleItems, availableCardKinds } = input;
	if (typeof page !== 'string' || !Object.hasOwn(destinations, page)) {
		throw new Error('Unknown agent destination.');
	}
	const filterId =
		typeof listFilter?.filterId === 'string' ? listFilter.filterId.trim().slice(0, 40) : '';
	return {
		page,
		selection: publishedItem(selection),
		knownThreads: publishedThreads(input.knownThreads ?? []),
		knownLiveAgents: publishedAgents(input.knownLiveAgents ?? []),
		listFilter:
			filterId && typeof listFilter?.label === 'string'
				? { filterId, label: listFilter.label.trim().slice(0, 120) }
				: null,
		visibleItems: visibleItems
			.map(publishedItem)
			.filter((item) => item !== null)
			.slice(0, 50),
		availableCardKinds: [...new Set(availableCardKinds)]
			.filter((kind) => typeof kind === 'string' && Object.hasOwn(cardKinds, kind))
			.slice(0, 20),
	};
}

interface AgentLocationStore {
	readonly subscribe: (listener: () => void) => () => void;
	readonly publish: (value: PublishedAgentLocation) => void;
	readonly clear: (value: PublishedAgentLocation) => void;
	readonly read: () => PublishedAgentLocation | null;
}

function createLocationStore(): AgentLocationStore {
	const listeners = new Set<() => void>();
	let current: PublishedAgentLocation | null = null;
	function update(value: PublishedAgentLocation | null): void {
		if (current === value) return;
		current = value;
		for (const listener of listeners) listener();
	}
	return {
		subscribe(listener): () => void {
			listeners.add(listener);
			return (): void => {
				listeners.delete(listener);
			};
		},
		publish(value): void {
			update(value);
		},
		clear(value): void {
			if (current === value) update(null);
		},
		read: (): PublishedAgentLocation | null => current,
	};
}

const LocationContext = createContext<AgentLocationStore | null>(null);
export const AgentBoardsActive = createContext(true);

export function AgentLocationProvider(props: { readonly children: ReactNode }): ReactElement {
	const [store] = useState(() => createLocationStore());
	return <LocationContext.Provider value={store}>{props.children}</LocationContext.Provider>;
}

/** A page publishes after React commits. An outstanding answer consults the latest publication. */
export function useAgentLocation(location: PublishedAgentLocationInput | null): void {
	const store = useContext(LocationContext);
	const publish = useCallback(
		(published: PublishedAgentLocation | null) => {
			if (!store || !published) return undefined;
			store.publish(published);
			return () => store.clear(published);
		},
		[store],
	);
	const published = useMemo(
		() =>
			location === null || !store
				? null
				: {
						...publicAgentLocation(location),
						...(location.onViewAction ? { onViewAction: location.onViewAction } : {}),
						...(location.boardThreads ? { boardThreads: location.boardThreads } : {}),
						...(location.unreadThreadIds ? { unreadThreadIds: location.unreadThreadIds } : {}),
						...(location.liveAgents ? { liveAgents: location.liveAgents } : {}),
						...(location.onSelectBoardThread
							? { onSelectBoardThread: location.onSelectBoardThread }
							: {}),
						...(location.onReplyOnBoard ? { onReplyOnBoard: location.onReplyOnBoard } : {}),
						...(location.onNudgeAgent ? { onNudgeAgent: location.onNudgeAgent } : {}),
					},
		[location, store],
	);
	usePublishedValue(published, publish);
}

export function AgentPageLocation(props: PublishedAgentLocationInput): null {
	useAgentLocation(props);
	return null;
}

export function useCurrentAgentLocation(): () => PublishedAgentLocation | null {
	const store = useContext(LocationContext);
	return useCallback((): PublishedAgentLocation | null => store?.read() ?? null, [store]);
}

const noSubscription = (): (() => void) => () => {};
const noLocation = (): null => null;

export function usePublishedAgentLocation(): PublishedAgentLocation | null {
	const store = useContext(LocationContext);
	return useSyncExternalStore(
		store?.subscribe ?? noSubscription,
		store?.read ?? noLocation,
		noLocation,
	);
}
