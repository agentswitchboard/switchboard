import type { WireApprovalRequestView } from '#sign-in-core/person-link/person-link-calls';
import {
	listMyMachineSessionApprovals,
	type SessionApprovalsListing,
} from '#sign-in-core/person-link/session-approvals-client';
import type { SessionApprovalCursor } from '#sign-in-core/person-link/session-approvals-wire';

import { loadPersonApprovals, type PersonApprovalsLoad } from './person-approval-lists';
import { centralQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';

type CentralKey = ReturnType<typeof centralQueryKey>;
export type LoadedPersonApprovals = Extract<PersonApprovalsLoad, { kind: 'loaded' }>;
export type LoadedSessionApprovals = Extract<SessionApprovalsListing, { kind: 'loaded' }>;

/**
 * The two Central lists behind Approvals. The page and the shell's badge read them under the same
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
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'listPersonApprovals', {
			filter,
			shape: 'batch',
		}),
		staleTime: 15_000,
		queryFn: async () => {
			const result = await loadPersonApprovals({ link: store.checked, filter });
			if (result.kind !== 'loaded') throw new Error('Approval list unavailable');
			return result;
		},
	};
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

export function isWaitingApprovalView(view: WireApprovalRequestView): boolean {
	return view.state.kind !== 'ended';
}
