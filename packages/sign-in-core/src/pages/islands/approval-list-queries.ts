import type { PendingApprovalDevice } from '#sign-in-core/contracts/sign-in-navigation';
import {
	listMcpToolApprovals,
	type McpToolApprovalsListing,
} from '#sign-in-core/person-link/mcp-tool-approvals-client';
import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import {
	listMyMachineSessionApprovals,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type { SessionApprovalCursor } from '#sign-in-core/person-link/session-approvals-wire';

import { loadPersonApprovals, type PersonApprovalsLoad } from './person-approval-lists';
import {
	centralQueryKey,
	PersonLinkQueryFailure,
	signInQueryKey,
} from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

type CentralKey = ReturnType<typeof centralQueryKey>;
export type LoadedPersonApprovals = Extract<PersonApprovalsLoad, { kind: 'loaded' }> & {
	/** A decision is final even if its follow-up read failed or an older page arrives later. */
	readonly settledIds?: readonly string[];
};
export type LoadedSessionApprovals = Extract<SessionApprovalsListing, { kind: 'loaded' }>;

/**
 * The three Central lists behind Approvals. The page and the shell's badge read them under the same
 * keys, so a decision or a refresh on the page moves the badge too.
 */
export function personApprovalsListQuery(
	store: PersonLinkStore,
	filter: 'waiting' | 'all',
): {
	readonly queryKey: CentralKey;
	readonly staleTime: number;
	readonly queryFn: () => Promise<LoadedPersonApprovals>;
} {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	const queryKey = centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {
		filter,
		shape: 'batch',
	});
	return {
		queryKey,
		staleTime: 15_000,
		queryFn: async (): Promise<LoadedPersonApprovals> => {
			const result = await loadPersonApprovals({ link: store.checked, filter });
			switch (result.kind) {
				case 'not-permitted':
					throw new PersonLinkQueryFailure({
						kind: 'link-refused',
						reason: { kind: 'notPermitted' },
					});
				case 'unavailable':
					throw new PersonLinkQueryFailure({ kind: 'unavailable' });
				case 'loaded':
					break;
				default:
					return result satisfies never;
			}
			const settled = store.queryClient.getQueryData<LoadedPersonApprovals>(queryKey)?.settledIds;
			return settled?.length
				? {
						...result,
						settledIds: settled.filter((id) =>
							result.views.some((view) => view.requestId === id && isWaitingApprovalView(view)),
						),
					}
				: result;
		},
	};
}

export function isSessionApprovalExpired(expiresAt: string, nowMs: number): boolean {
	const deadlineMs = Date.parse(expiresAt);
	return Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
}

export function sessionApprovalsListQuery(store: PersonLinkStore): {
	readonly queryKey: CentralKey;
	readonly staleTime: number;
	readonly initialPageParam: SessionApprovalCursor | null;
	readonly queryFn: (context: {
		readonly pageParam: SessionApprovalCursor | null;
	}) => Promise<LoadedSessionApprovals>;
	readonly getNextPageParam: (page: LoadedSessionApprovals) => SessionApprovalCursor | null;
} {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'personSessionApproval', {
			operation: 'listMyMachineSessionApprovals',
			shape: 'infinite',
			workspaceId: null,
			kind: null,
		}),
		staleTime: 15_000,
		initialPageParam: null,
		queryFn: async ({ pageParam }) => {
			const page = await listMyMachineSessionApprovals(store.checked, undefined, {
				after: pageParam,
			});
			if (page.kind !== 'loaded') throw new Error('Session approvals unavailable');
			return page;
		},
		getNextPageParam: (page) => page.nextCursor,
	};
}

export type LoadedMcpToolApprovals = Extract<McpToolApprovalsListing, { kind: 'loaded' }>;

export function mcpPersonQueryKey(store: PersonLinkStore, params: object): CentralKey {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return centralQueryKey(sessionGeneration, organizationId, 'mcpPerson', params);
}

/** `all` makes Central scan the whole history: only the page asks for it, and only on demand. */
export function mcpToolApprovalsListQuery(
	store: PersonLinkStore,
	filter: 'waiting' | 'all',
): {
	readonly queryKey: CentralKey;
	readonly staleTime: number;
	readonly initialPageParam: string | null;
	readonly queryFn: (context: {
		readonly pageParam: string | null;
	}) => Promise<LoadedMcpToolApprovals>;
	readonly getNextPageParam: (page: LoadedMcpToolApprovals) => string | null;
} {
	return {
		queryKey: mcpPersonQueryKey(store, {
			operation: 'listMcpToolApprovals',
			filter,
			shape: 'infinite',
		}),
		staleTime: 15_000,
		initialPageParam: null,
		queryFn: async ({ pageParam }) => {
			const page = await listMcpToolApprovals(store.checked, { filter, cursor: pageParam });
			if (page.kind !== 'loaded') throw new Error('Portal approvals unavailable');
			return page;
		},
		getNextPageParam: (page) => page.nextCursor,
	};
}

export const pendingMachineLoginsEndpoint = 'pending-machine-logins';
export type PendingMachineLoginReader = (
	signal: AbortSignal,
) => Promise<readonly PendingApprovalDevice[]>;

/** Shared between `/approvals` and the shell badge so both update from one read. */
export function pendingMachineLoginsQuery(
	store: PersonLinkStore,
	readPendingLogins: PendingMachineLoginReader,
	initial?: {
		readonly data: readonly PendingApprovalDevice[];
		readonly updatedAt: number;
	},
): {
	readonly queryKey: ReturnType<typeof signInQueryKey>;
	readonly staleTime: number;
	readonly queryFn: (context: {
		readonly signal: AbortSignal;
	}) => Promise<readonly PendingApprovalDevice[]>;
	readonly initialData?: readonly PendingApprovalDevice[];
	readonly initialDataUpdatedAt?: number;
} {
	return {
		queryKey: signInQueryKey(
			store.getSnapshot().sessionGeneration,
			pendingMachineLoginsEndpoint,
			{},
		),
		staleTime: 15_000,
		queryFn: ({ signal }) => readPendingLogins(signal),
		...(initial === undefined
			? {}
			: { initialData: initial.data, initialDataUpdatedAt: initial.updatedAt }),
	};
}

export function isWaitingApprovalView(view: WireApprovalRequestView): boolean {
	return view.state.kind !== 'ended';
}
