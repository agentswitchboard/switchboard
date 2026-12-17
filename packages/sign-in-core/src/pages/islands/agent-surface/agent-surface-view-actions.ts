import type { ComposerDestination } from '@agent-collaboration/switchboard-auth-ui/catalog';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';

import type { AgentViewAction, PublishedAgentLocation } from './use-agent-location';

const pages = {
	approvals: '/approvals',
	workspaces: '/organization-admin',
	machines: '/machines',
	people: '/people',
	security: '/me',
} as const satisfies Record<ComposerDestination, string>;

export function dispatchAgentViewAction(
	action: AgentViewAction,
	scope: {
		readonly location: PublishedAgentLocation;
		readonly navigation: SignedInNavigationState;
		readonly navigate: (href: string) => void;
	},
): 'applied' | 'unavailable' | 'unpublished' {
	const { location, navigation, navigate } = scope;
	switch (action.kind) {
		case 'go-to-page': {
			const path = pages[action.page];
			if (
				path === '/organization-admin'
					? !navigation.showOrganizationAdmin
					: !navigation.destinations.includes(path)
			)
				return 'unavailable';
			navigate(path);
			return 'applied';
		}
		case 'select-item':
		case 'open-detail':
			if (
				![location.selection, ...location.visibleItems].some(
					(item) => item?.itemKind === action.itemKind && item.itemId === action.itemId,
				) &&
				!(
					action.itemKind === 'thread' &&
					location.knownThreads.some((thread) => thread.threadId === action.itemId)
				) &&
				!(
					action.itemKind === 'live-agent' &&
					location.knownLiveAgents.some((agent) => agent.actorId === action.itemId)
				)
			)
				return 'unpublished';
			break;
		case 'set-filter':
			if (location.listFilter?.filterId !== action.filterId) return 'unpublished';
			break;
	}
	if (!location.onViewAction) return 'unavailable';
	location.onViewAction(action);
	return 'applied';
}
