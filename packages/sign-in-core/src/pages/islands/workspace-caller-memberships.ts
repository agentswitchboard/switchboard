import { useState, useRef, useCallback, useImperativeHandle, useSyncExternalStore } from 'react';

import {
	withDirectoryMemberships,
	type DirectorySnapshot,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { WorkspaceMembershipPort } from '#sign-in-core/person-link/workspace-membership-client';
import type { CallerWorkspaceMembership } from '#sign-in-core/person-link/workspace-membership-wire';

import { createIslandStore } from './island-subscriptions';

/**
 * The page's one monotonic count: each directory read takes a tick when it starts, each membership
 * call answer when it arrives, so a listing and an answer can be ordered.
 */
export interface MembershipOrderClock {
	readonly next: () => number;
}

export function createMembershipOrderClock(): MembershipOrderClock {
	let ticks = 0;
	return {
		next: (): number => {
			ticks += 1;
			return ticks;
		},
	};
}

/** The caller's memberships, when each workspace's latest answer arrived, and the listing applied. */
interface CallerMembershipsModel {
	readonly memberships: ReadonlyMap<string, CallerWorkspaceMembership>;
	readonly answeredAt: ReadonlyMap<string, number>;
	/** When the latest applied listing's read started; an older listing is not applied. */
	readonly directoryStartedAt: number;
}

/** One workspace whose effective membership a directory listing changed. */
export interface DirectoryMembershipChange {
	readonly workspaceId: string;
	readonly before: CallerWorkspaceMembership;
	readonly after: CallerWorkspaceMembership;
}

export interface CallerMemberships {
	readonly callerMemberships: ReadonlyMap<string, CallerWorkspaceMembership>;
	/** What a membership call's answer says the caller's membership of one workspace is now. */
	readonly answerCallerMembership: (
		workspaceId: string,
		membership: CallerWorkspaceMembership,
	) => void;
	/** Central said the caller no longer manages it: an active manager becomes an operator (D123). */
	readonly answerNoLongerManager: (workspaceId: string) => void;
	/** Applies a directory listing; answers the known memberships it changed. */
	readonly applyDirectory: (snapshot: DirectorySnapshot) => readonly DirectoryMembershipChange[];
	readonly applyDirectoryPage: (
		snapshot: DirectorySnapshot,
	) => readonly DirectoryMembershipChange[];
}

const emptyModel: CallerMembershipsModel = {
	memberships: new Map(),
	answeredAt: new Map(),
	directoryStartedAt: 0,
};

/**
 * The caller's workspace memberships: the port's listing, then each directory listing the page
 * reads, ordered against membership call answers by the page's order clock. Reads and answers
 * publish immutable snapshots to the same store.
 */
export function useCallerMemberships(props: {
	readonly membershipPort: WorkspaceMembershipPort | undefined;
	/** The page's order clock; without one the hook keeps its own. */
	readonly orderClock: MembershipOrderClock | undefined;
	readonly onUnavailable: () => void;
}): CallerMemberships {
	const { membershipPort, onUnavailable } = props;
	const [ownClock] = useState(createMembershipOrderClock);
	const clock = props.orderClock ?? ownClock;
	const [directory] = useState(() => createIslandStore(emptyModel));
	const onUnavailableRef = useRef(onUnavailable);
	useImperativeHandle(onUnavailableRef, () => onUnavailable, [onUnavailable]);

	const applyDirectory = useCallback(
		(snapshot: DirectorySnapshot): readonly DirectoryMembershipChange[] => {
			const before = directory.getSnapshot();
			if (snapshot.startedAt <= before.directoryStartedAt) return [];
			const after = withDirectoryMemberships({
				current: before.memberships,
				snapshot,
				answeredAt: before.answeredAt,
			});
			directory.publish({ ...before, memberships: after, directoryStartedAt: snapshot.startedAt });
			// Every known workspace, listed or omitted: an omitted one may have just been lost.
			return Array.from(after).flatMap(([workspaceId, now]): DirectoryMembershipChange[] => {
				const was = before.memberships.get(workspaceId);
				return was === undefined || was === now ? [] : [{ workspaceId, before: was, after: now }];
			});
		},
		[directory],
	);

	const applyDirectoryPage = useCallback(
		(snapshot: DirectorySnapshot): readonly DirectoryMembershipChange[] => {
			const before = directory.getSnapshot();
			const after = withDirectoryMemberships({
				current: before.memberships,
				snapshot,
				answeredAt: before.answeredAt,
			});
			directory.publish({ ...before, memberships: after });
			return Array.from(after).flatMap(([workspaceId, now]): DirectoryMembershipChange[] => {
				const was = before.memberships.get(workspaceId);
				return was === undefined || was === now ? [] : [{ workspaceId, before: was, after: now }];
			});
		},
		[directory],
	);

	const subscribeMemberships = useCallback(
		(notify: () => void) => {
			const unsubscribe = directory.subscribe(notify);
			if (membershipPort === undefined) return unsubscribe;
			let cancelled = false;
			const startedAt = clock.next();
			void membershipPort
				.listCallerMemberships()
				.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }))
				.then((listed): void => {
					if (cancelled) return;
					if (listed.kind === 'unavailable') onUnavailableRef.current?.();
					else
						applyDirectory({
							entries: listed.entries,
							startedAt,
							...(listed.coveredRange ? { coveredRange: listed.coveredRange } : {}),
						});
				});
			return (): void => {
				cancelled = true;
				unsubscribe();
			};
		},
		[membershipPort, clock, applyDirectory, directory],
	);
	const model = useSyncExternalStore(
		subscribeMemberships,
		directory.getSnapshot,
		directory.getSnapshot,
	);

	const answerCallerMembership = useCallback(
		(workspaceId: string, membership: CallerWorkspaceMembership): void => {
			const latest = directory.getSnapshot();
			directory.publish({
				...latest,
				memberships: new Map(latest.memberships).set(workspaceId, membership),
				answeredAt: new Map(latest.answeredAt).set(workspaceId, clock.next()),
			});
		},
		[clock, directory],
	);
	const answerNoLongerManager = useCallback(
		(workspaceId: string): void => {
			if (directory.getSnapshot().memberships.get(workspaceId) === 'activeManager')
				answerCallerMembership(workspaceId, 'activeOperator');
		},
		[answerCallerMembership, directory],
	);
	return {
		callerMemberships: model.memberships,
		answerCallerMembership,
		answerNoLongerManager,
		applyDirectory,
		applyDirectoryPage,
	};
}
