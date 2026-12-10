import type {
	ConfirmSecondFactor,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

/** The most rows central returns for one page of `listOrganizationWorkspaces`. */
const workspacePageLimit = 100;

/** The workspaces a person can pick for a machine, or why no complete list came back. */
export type ActiveWorkspaceListing =
	| { readonly kind: 'listed'; readonly workspaces: readonly OrganizationWorkspace[] }
	/**
	 * No complete list: the link did not open, central refused or did not answer, or the pages did
	 * not chain. The page shows each the same way and offers a reload.
	 */
	| { readonly kind: 'unavailable' };

interface WorkspaceListingProps {
	readonly link: OrganizationAdminLink;
	/** A fresh UUIDv7 for each page call's operation ID. */
	readonly nextId: () => string;
}

/** `listOrganizationWorkspaces` never asks for a second factor, so none is ever confirmed here. */
const noSecondFactor: ConfirmSecondFactor = async (): Promise<boolean> => false;

/**
 * Every page of the organization's workspaces, in central's order, then only the active ones.
 * Central orders rows by workspace ID and names the last row of a page as `next` when more
 * follow; a page that breaks that chain could hide rows, so it counts as no list at all.
 */
export async function listActiveOrganizationWorkspaces(
	props: WorkspaceListingProps,
): Promise<ActiveWorkspaceListing> {
	const listed = await listEveryOrganizationWorkspace(props);
	return listed === null
		? { kind: 'unavailable' }
		: { kind: 'listed', workspaces: listed.filter((workspace) => workspace.state === 'active') };
}

/**
 * Every workspace central lists for the caller, archived ones included, in central's order; null
 * when no complete list came back.
 */
export function listEveryOrganizationWorkspace(
	props: WorkspaceListingProps,
): Promise<readonly OrganizationWorkspace[] | null> {
	return listPagesAfter(props, null, []);
}

/** One page after `after`, then the pages after it: each page starts at the previous cursor. */
async function listPagesAfter(
	props: WorkspaceListingProps,
	after: string | null,
	earlier: readonly OrganizationWorkspace[],
): Promise<readonly OrganizationWorkspace[] | null> {
	const page = await props.link.call(
		{
			call: 'listOrganizationWorkspaces',
			body: { operationId: props.nextId(), after, limit: workspacePageLimit },
		},
		noSecondFactor,
	);
	if (page.kind !== 'answered') return null;
	const workspaces = page.answer.workspaces.map((entry) => entry.workspace);
	let previous = after;
	for (const workspace of workspaces) {
		if (previous !== null && workspace.workspaceId <= previous) return null;
		previous = workspace.workspaceId;
	}
	const listed = [...earlier, ...workspaces];
	const { next } = page.answer;
	if (next === null) return listed;
	if (next !== previous || next === after) return null;
	return listPagesAfter(props, next, listed);
}
