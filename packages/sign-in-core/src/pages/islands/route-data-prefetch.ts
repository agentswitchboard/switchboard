import { boardsDirectoryQuery } from './boards-directory-query';
import { machinesKnownWorkspacesQuery } from './known-workspaces-query';
import type { SignedInAppState } from './sign-in-island-state';
import type { SignedInSession } from './signed-in-session';

export function prefetchSignedInRouteData({
	state,
	session,
	nextId,
	search,
}: {
	readonly state: SignedInAppState;
	readonly session: SignedInSession | undefined;
	readonly nextId: () => string;
	readonly search: string;
}): void {
	const { navigation } = state;
	const store = session?.store;
	if (
		!store?.isActive() ||
		state.initialRouteContext?.kind === 'contribution' ||
		store.getSnapshot().organizationId !== navigation.activeOrganization.organizationId
	)
		return;
	const client = store.queryClient;
	if (navigation.page === '/people') {
		void import('./people-list-query')
			.then(({ peopleListPageQuery }) =>
				store.isActive() ? client.prefetchQuery(peopleListPageQuery(store)) : undefined,
			)
			.catch(() => undefined);
		return;
	}
	if (state.centralWebSocketOrigin === null) return;
	switch (navigation.page) {
		case '/approvals': {
			const focus = navigation.focusedApprovalId;
			if (focus !== undefined) {
				void import('./approval-directory-queries')
					.then(({ focusedApprovalQuery }) =>
						store.isActive() ? client.prefetchQuery(focusedApprovalQuery(store, focus)) : undefined,
					)
					.catch(() => undefined);
				return;
			}
			void import('./approval-list-queries')
				.then((queries) => {
					if (!store.isActive()) return;
					void client.prefetchQuery(queries.personApprovalsListQuery(store, 'waiting'));
					void client.prefetchInfiniteQuery(queries.sessionApprovalsListQuery(store));
					void client.prefetchInfiniteQuery(queries.mcpToolApprovalsListQuery(store, 'waiting'));
				})
				.catch(() => undefined);
			void import('./approval-directory-queries')
				.then(({ approvalsMachineLabelsQuery }) =>
					store.isActive()
						? client.prefetchQuery(approvalsMachineLabelsQuery(store, nextId))
						: undefined,
				)
				.catch(() => undefined);
			void client.prefetchQuery(machinesKnownWorkspacesQuery(store, nextId));
			break;
		}
		case '/machines':
			void import('./machine-directory-queries')
				.then(({ machinesInventoryQuery }) =>
					store.isActive()
						? client.prefetchInfiniteQuery(machinesInventoryQuery(store, nextId))
						: undefined,
				)
				.catch(() => undefined);
			void client.prefetchQuery(machinesKnownWorkspacesQuery(store, nextId));
			break;
		case '/organization-admin': {
			const params = new URLSearchParams(search);
			if (
				params.get('tab') === 'manage' ||
				params.get('tab') === 'signing-keys' ||
				params.has('createWorkspace')
			)
				return;
			void client.prefetchQuery(
				boardsDirectoryQuery(store, navigation.activeOrganization.role === 'owner', nextId),
			);
			break;
		}
		case '/device':
		case '/me':
			break;
		default:
			navigation.page satisfies never;
	}
}
