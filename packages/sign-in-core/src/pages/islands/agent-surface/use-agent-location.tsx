/** @jsxImportSource react */
import type {
	AgentLocationContext,
	ComposerDestination,
	SwitchboardCardKindId,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import type { TaskStreamViewAction } from '@agent-collaboration/switchboard-genui';
import * as React from 'react';

export type AgentViewAction = TaskStreamViewAction<ComposerDestination>;
export interface PublishedAgentLocation extends AgentLocationContext {
	readonly onViewAction?: (action: AgentViewAction) => void;
}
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

export function publicAgentLocation(input: AgentLocationContext): AgentLocationContext {
	const { page, selection, listFilter, visibleItems, availableCardKinds } = input;
	if (typeof page !== 'string' || !Object.hasOwn(destinations, page)) {
		throw new Error('Unknown agent destination.');
	}
	const filterId =
		typeof listFilter?.filterId === 'string' ? listFilter.filterId.trim().slice(0, 40) : '';
	return {
		page,
		selection: publishedItem(selection),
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
	readonly publish: (value: PublishedAgentLocation) => void;
	readonly clear: (value: PublishedAgentLocation) => void;
	readonly read: () => PublishedAgentLocation | null;
}

function createLocationStore(): AgentLocationStore {
	let current: PublishedAgentLocation | null = null;
	return {
		publish(value): void {
			current = value;
		},
		clear(value): void {
			if (current === value) current = null;
		},
		read: (): PublishedAgentLocation | null => current,
	};
}

const LocationContext = React.createContext<AgentLocationStore | null>(null);
export const AgentBoardsActive = React.createContext(true);

export function AgentLocationProvider(props: {
	readonly children: React.ReactNode;
}): React.ReactElement {
	const [store] = React.useState(() => createLocationStore());
	return <LocationContext.Provider value={store}>{props.children}</LocationContext.Provider>;
}

/** A page publishes after React commits. An outstanding answer consults the latest publication. */
export function useAgentLocation(location: PublishedAgentLocation | null): void {
	const store = React.useContext(LocationContext);
	React.useLayoutEffect(() => {
		if (store === null || location === null) return undefined;
		const published = {
			...publicAgentLocation(location),
			...(location.onViewAction ? { onViewAction: location.onViewAction } : {}),
		};
		store.publish(published);
		return (): void => store.clear(published);
	}, [location, store]);
}

export function AgentPageLocation(props: PublishedAgentLocation): null {
	useAgentLocation(props);
	return null;
}

export function useCurrentAgentLocation(): () => PublishedAgentLocation | null {
	const store = React.useContext(LocationContext);
	return React.useCallback((): PublishedAgentLocation | null => store?.read() ?? null, [store]);
}
