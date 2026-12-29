// Pages import this module at first load. The matcher itself stays with the lazy agent host.

export type AgentLocalItemKind = 'approval' | 'machine' | 'member';

/** Where a match leads: another page, or an item the showing page already holds. */
export type AgentLocalTarget =
	| { readonly kind: 'navigate'; readonly href: string }
	| {
			readonly kind: 'select-item';
			readonly itemKind: AgentLocalItemKind;
			readonly itemId: string;
	  };

/** One instant match the surface offers while the person types. */
export type AgentLocalMatch = AgentLocalTarget & {
	readonly matchId: string;
	readonly label: string;
	/** Tells apart items that share a label. */
	readonly detail?: string;
};

/**
 * What a page lets `⌘K` search. It stays in the browser: names, emails and device links may appear
 * here and never in the location the agent is sent.
 */
export interface AgentLocalSearch {
	readonly items: readonly AgentLocalSearchItem[];
	/** What was searched, for example `50 machines loaded`. */
	readonly scopeLabel: string;
	/** Loads what the search could not see; absent when everything is loaded. */
	readonly loadMore?: {
		readonly label: string;
		readonly pending: boolean;
		readonly onLoad: () => void;
	};
	readonly onSelectItem: (itemKind: AgentLocalItemKind, itemId: string) => void;
}

/** `1 machine loaded`, `9 machines loaded`. */
export function loadedScopeLabel(count: number, one: string, many: string): string {
	return `${String(count)} ${count === 1 ? one : many} loaded`;
}

export interface AgentLocalSearchItem {
	readonly label: string;
	readonly detail?: string;
	/** Everything a person may type to find it, in any case. */
	readonly searchText: string;
	readonly target: AgentLocalTarget;
}

/** Broad on purpose: a half-typed address must not reach the agent on Enter either. */
const EMAIL_TEXT = /[^\s@]+@[^\s@]*/u;

export function containsEmailText(text: string): boolean {
	return EMAIL_TEXT.test(text);
}
