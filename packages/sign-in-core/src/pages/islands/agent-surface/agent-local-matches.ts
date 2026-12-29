import type {
	ComposerDestination,
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { matchAuthFastSearchHit } from '@agent-collaboration/switchboard-auth-ui/composer';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';

import {
	containsEmailText,
	type AgentLocalMatch,
	type AgentLocalSearch,
} from './agent-local-search';

export interface AgentLocalMatchContext {
	readonly navigation: SignedInNavigationState;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly localSearch?: AgentLocalSearch | undefined;
}

interface DestinationEntry {
	readonly destination: ComposerDestination;
	readonly label: string;
	readonly href: string;
	/** Words a person may start typing to reach it. */
	readonly terms: readonly string[];
}

const SECURITY_SUB_DESTINATIONS = [
	{
		matchId: 'security-signing-keys',
		label: 'Organization signing keys',
		href: '/me?tab=signing-keys',
		terms: ['signing keys', 'organization keys', 'rotate key'],
	},
];

const DESTINATION_ENTRIES: readonly DestinationEntry[] = [
	{
		destination: 'approvals',
		label: 'Go to Approvals',
		href: '/approvals',
		terms: ['approvals', 'pending approvals'],
	},
	{
		destination: 'workspaces',
		label: 'Go to Workspaces',
		href: '/organization-admin',
		terms: ['workspaces'],
	},
	{
		destination: 'machines',
		label: 'Go to Machines',
		href: '/machines',
		terms: ['machines', 'enrolled machines', 'hosts'],
	},
	{ destination: 'people', label: 'Go to People', href: '/people', terms: ['people', 'members'] },
	{
		destination: 'security',
		label: 'Go to Security',
		href: '/me',
		terms: ['security', 'passkeys', 'security & passkeys'],
	},
];

/** Shortest prefix that offers a destination, so a single letter does not list everything. */
const MIN_PREFIX_LENGTH = 2;

/** Destinations this person may open: Workspaces only for owners, Machines, People and Security when listed. */
function availableDestinations(navigation: SignedInNavigationState): readonly DestinationEntry[] {
	return DESTINATION_ENTRIES.filter((entry) => {
		switch (entry.destination) {
			case 'approvals':
				return true;
			case 'workspaces':
				return navigation.showOrganizationAdmin;
			case 'machines':
				return navigation.destinations.includes('/machines');
			case 'people':
				return navigation.destinations.includes('/people');
			case 'security':
				return navigation.destinations.includes('/me');
			default:
				return entry.destination satisfies never;
		}
	});
}

function destinationMatchesQuery(entry: Pick<DestinationEntry, 'terms'>, query: string): boolean {
	return entry.terms.some(
		(term) => term.startsWith(query) || term.split(' ').some((word) => word.startsWith(query)),
	);
}

/**
 * The surface's first tier (R2, M4): the page's loaded items, destinations and known workspaces
 * matching what the person typed, worked out in the browser with no network call. A page named
 * exactly comes first, then every matching item (the list scrolls). The exact destination matcher
 * (`matchAuthFastSearchHit`) still applies; prefixes such as "appro" match as well. Only
 * destinations this person can open are offered.
 */
export function matchAgentLocalHits(
	rawPrompt: string,
	context: AgentLocalMatchContext,
): readonly AgentLocalMatch[] {
	const query = rawPrompt.trim().toLowerCase();
	if (query.length === 0) return [];
	const destinations = availableDestinations(context.navigation);
	const matches: AgentLocalMatch[] = [];

	const exactHit = matchAuthFastSearchHit(rawPrompt);
	const exactDestination =
		exactHit?.kind === 'destination'
			? destinations.find((entry) => entry.destination === exactHit.destination)
			: undefined;
	if (exactDestination !== undefined) {
		matches.push({
			kind: 'navigate',
			matchId: `destination-${exactDestination.destination}`,
			label: exactDestination.label,
			href: exactDestination.href,
		});
	}

	for (const { label, detail, searchText, target } of context.localSearch?.items ?? []) {
		if (!searchText.toLowerCase().includes(query)) continue;
		matches.push({
			...target,
			matchId:
				target.kind === 'navigate' ? `link-${target.href}` : `${target.itemKind}-${target.itemId}`,
			label,
			...(detail === undefined ? {} : { detail }),
		});
	}

	if (query.length >= MIN_PREFIX_LENGTH) {
		for (const entry of destinations) {
			if (entry === exactDestination || !destinationMatchesQuery(entry, query)) continue;
			matches.push({
				kind: 'navigate',
				matchId: `destination-${entry.destination}`,
				label: entry.label,
				href: entry.href,
			});
		}
	}

	if (context.navigation.showOrganizationAdmin && query.length >= MIN_PREFIX_LENGTH) {
		if (context.navigation.destinations.includes('/me')) {
			for (const entry of SECURITY_SUB_DESTINATIONS) {
				if (destinationMatchesQuery(entry, query))
					matches.push({
						kind: 'navigate',
						matchId: entry.matchId,
						label: entry.label,
						href: entry.href,
					});
			}
		}
		for (const workspace of context.knownWorkspaces) {
			if (!workspace.name.toLowerCase().includes(query)) continue;
			matches.push({
				kind: 'navigate',
				matchId: `workspace-${workspace.id}`,
				label: `Workspace ${workspace.name}`,
				href: '/organization-admin',
			});
		}
	}

	return matches;
}

/** What Enter does with the typed text when the person has not moved the highlight. */
export type AgentEnterDefault = 'reply' | 'open-first-match' | 'ask' | 'nothing';

/**
 * A reply in a running task always sends. Otherwise Enter opens the first match, or asks when
 * nothing matches; text holding an email address is asked only by choosing the Ask row.
 */
export function resolveAgentEnterDefault(input: {
	readonly text: string;
	readonly matchCount: number;
	readonly replying: boolean;
}): AgentEnterDefault {
	if (input.replying) return 'reply';
	if (input.text.trim().length === 0) return 'nothing';
	if (input.matchCount > 0) return 'open-first-match';
	return containsEmailText(input.text) ? 'nothing' : 'ask';
}
