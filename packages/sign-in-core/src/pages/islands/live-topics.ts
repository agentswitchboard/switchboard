import type { QueryClient, Query } from '@tanstack/react-query';

import type { PersonLinkCallName } from '#sign-in-core/person-link/person-link-calls';
import type { LiveTopic } from '#sign-in-core/person-link/person-link-core-frame';

import {
	fetchPersonInbox,
	listOrganizationMachines,
	listOrganizationWorkspaces,
	listPersonApprovals,
	listThreadPosts,
	listWorkspaceThreads,
	lookupOrganizationWorkspace,
	mcpPerson,
	pendingMachineLoginsEndpoint,
	personSessionApproval,
	readOrganizationChangeRecords,
	readPersonApproval,
	workspaceJoinRequest,
	workspaceMembership,
} from './person-link-query-factories';
import type { PersonLinkSnapshot } from './person-link-store';

const callsOfTopic = {
	approvals: [listPersonApprovals, readPersonApproval, personSessionApproval, mcpPerson],
	machines: [listOrganizationMachines],
	boards: [listWorkspaceThreads, listThreadPosts],
	inbox: [fetchPersonInbox],
	workspaces: [
		listOrganizationWorkspaces,
		lookupOrganizationWorkspace,
		readOrganizationChangeRecords,
		workspaceMembership,
		workspaceJoinRequest,
	],
} satisfies Record<LiveTopic, readonly PersonLinkCallName[]>;

const liveTopicCalls: ReadonlySet<string> = new Set(Object.values(callsOfTopic).flat());

export function isLiveTopicCall(call: unknown): boolean {
	return typeof call === 'string' && liveTopicCalls.has(call);
}

export function createLiveTopics(input: {
	readonly queryClient: QueryClient;
	readonly scope: Pick<PersonLinkSnapshot, 'sessionGeneration' | 'organizationId'>;
	readonly isActive: () => boolean;
	readonly isVisible: () => boolean;
	readonly isOpen?: () => boolean;
}): {
	readonly markChanged: (topics: readonly LiveTopic[]) => void;
	readonly onVisible: () => void;
	readonly close: () => void;
} {
	const { queryClient, scope, isActive, isVisible, isOpen = () => true } = input;
	const running = new Set<LiveTopic>();
	const pending = new Set<LiveTopic>();
	function matches(topic: LiveTopic): (query: Query) => boolean {
		return ({ queryKey: key }) =>
			(key[0] === 'central' &&
				key[1] === scope.sessionGeneration &&
				key[2] === scope.organizationId &&
				callsOfTopic[topic].some((call) => call === key[3])) ||
			(topic === 'machines' &&
				key[0] === 'sign-in' &&
				key[1] === scope.sessionGeneration &&
				key[2] === pendingMachineLoginsEndpoint);
	}
	async function refresh(topic: LiveTopic): Promise<void> {
		const predicate = matches(topic);
		running.add(topic);
		let joining = true;
		try {
			do {
				pending.delete(topic);
				// An initial load or a manual refresh can predate this notice. Joining it
				// cannot by itself guarantee that the result contains the change.
				if (joining && queryClient.isFetching({ predicate, type: 'active' })) pending.add(topic);
				joining = false;
				await queryClient.invalidateQueries(
					{ predicate, refetchType: 'active' },
					{ cancelRefetch: false },
				);
			} while (isActive() && isVisible() && isOpen() && pending.has(topic));
		} finally {
			running.delete(topic);
		}
	}
	function markChanged(topics: readonly LiveTopic[]): void {
		if (!isActive()) return;
		for (const topic of new Set(topics)) {
			if (!isVisible() || !isOpen()) {
				pending.add(topic);
				void queryClient.invalidateQueries({ predicate: matches(topic), refetchType: 'none' });
			} else if (running.has(topic)) pending.add(topic);
			else void refresh(topic);
		}
	}
	return {
		markChanged,
		onVisible: () => markChanged([...pending]),
		close: () => {
			pending.clear();
			running.clear();
		},
	};
}
