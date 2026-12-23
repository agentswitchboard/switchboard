import { createContext } from 'react';
interface PresentationSearch {
	readonly tab?: 'boards' | 'manage' | 'signing-keys' | 'personal';
	readonly view?: 'map' | 'list';
}
export function validateRouteSearch(
	path: string,
	search: Record<string, unknown>,
): PresentationSearch {
	const { tab, view } = search;
	switch (path) {
		case '/organization-admin':
			return tab === 'manage' || tab === 'signing-keys' || tab === 'boards' ? { tab } : {};
		case '/me':
			return tab === 'personal' || tab === 'signing-keys' ? { tab } : {};
		case '/machines':
			return view === 'map' || view === 'list' ? { view } : {};
		default:
			return {};
	}
}
export const RouteSearch = createContext<
	| (PresentationSearch & { readonly replace: (patch: Record<string, string | undefined>) => void })
	| null
>(null);
