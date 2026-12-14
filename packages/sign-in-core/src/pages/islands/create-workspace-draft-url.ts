export interface CreateWorkspaceDraftInput {
	readonly name: string;
	readonly description: string;
}

export function readCreateWorkspaceDraftFromSearch(
	search: string,
): CreateWorkspaceDraftInput | null {
	const params = new URLSearchParams(search);
	const name = params.get('createWorkspace')?.trim() ?? '';
	if (name.length === 0) {
		return null;
	}
	return {
		name,
		description: params.get('createWorkspaceDescription') ?? '',
	};
}

export function buildCleanedCreateWorkspaceUrl(loc: {
	readonly pathname: string;
	readonly search: string;
	readonly hash: string;
}): string {
	const params = new URLSearchParams(loc.search);
	params.delete('createWorkspace');
	params.delete('createWorkspaceDescription');
	const nextSearch = params.toString();
	return `${loc.pathname}${nextSearch.length > 0 ? `?${nextSearch}` : ''}${loc.hash}`;
}
