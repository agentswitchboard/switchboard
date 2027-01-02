/** @jsxImportSource react */
import {
	WorkspacesPanel,
	type LoadMorePaginationProps,
	type WorkspacesMachinesSummaryView,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import type { MachinesOperationState } from '@agent-collaboration/switchboard-auth-ui/machines';
import { QueryObserver } from '@tanstack/react-query';
import {
	useRef,
	useState,
	useMemo,
	useSyncExternalStore,
	useCallback,
	useImperativeHandle,
	type ReactElement,
} from 'react';
import { flushSync } from 'react-dom';
import { z } from 'zod';

import {
	createOrganizationAdminLink,
	revokeOrganizationMachineEnrollment,
	type OrganizationAdminLink,
	type OrganizationAdminPorts,
	type RevokeMachineEnrollmentOutcome,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	auditChangeRowsOf,
	changeRecordsVisibleWith,
	describeChangeRecord,
} from '#sign-in-core/pages/islands/organization-admin-change-records';
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';
import {
	createPersonLinkWorkspacePorts,
	type PersonLinkWorkspacePorts,
	type ReadCallerMemberships,
} from '#sign-in-core/pages/islands/person-link-workspace-ports';
import { createMembershipOrderClock } from '#sign-in-core/pages/islands/workspace-caller-memberships';
import {
	useWorkspaceMembersController,
	type WorkspaceMembersStatusTone,
} from '#sign-in-core/pages/islands/workspace-members-controller';
import {
	callerMembershipsOfEntries,
	fullDirectoryKeyRange,
	type DirectorySnapshot,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	buildCleanedCreateWorkspaceUrl,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
} from './create-workspace-draft-url';
import {
	createIslandStore,
	usePublishedValue,
	useConfirmationQueue,
	type IslandStore,
} from './island-subscriptions';
import {
	createOverviewLiveController,
	overviewViewOf,
} from './live-sync/organization-admin-live-observers';
import {
	createOrganizationWorkspace,
	type CreateWorkspaceOutcome,
} from './live-sync/organization-admin-manage-calls';
import {
	createOutcomeWords,
	revokeOutcomeWords,
	workspaceConfirmationHeading,
} from './organization-admin-outcomes';
import {
	centralQueryKey,
	isEvictedProtectedReadError,
	isPermissionOrAuthorityRefusal,
	PersonLinkQueryFailure,
} from './person-link-query-factories';
import { usePersonLinkStore, type PersonLinkStore } from './person-link-store';
import {
	loadOrganizationMachinesPage,
	machinePageFailure,
	type MachinesPage,
} from './person-machines-calls';

export {
	describeChangeRecord,
	buildCleanedCreateWorkspaceUrl,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
};

const noWorkspaces: readonly OrganizationWorkspace[] = [];

const enrollmentIdSchema = z.uuidv7();

export interface CreateWorkspaceDraftControl {
	readonly open: boolean;
	readonly name: string;
	readonly description: string;
	readonly onOpenChange: (open: boolean) => void;
	readonly onNameChange: (value: string) => void;
	readonly onDescriptionChange: (value: string) => void;
}

type MachineDirectory =
	| { readonly kind: 'loading' }
	| Extract<MachinesPage, { readonly kind: 'loaded' | 'unavailable' }>;
type LoadedMachinesPage = Extract<MachinesPage, { readonly kind: 'loaded' }>;

class MachineSummaryError extends Error {
	constructor(
		readonly failure: { readonly kind: 'unavailable'; readonly message: string },
		readonly authority: boolean,
	) {
		super(failure.message);
	}
}

function summaryOf(page: MachineDirectory): WorkspacesMachinesSummaryView {
	if (page.kind !== 'loaded') return page;
	const active = page.machines.filter((machine) => machine.state === 'active');
	return {
		kind: 'ready',
		activeCount: active.length,
		connectedCount: active.filter((machine) => machine.presence.kind === 'connected').length,
		revokedCount: page.machines.length - active.length,
		hasMore: page.next !== null,
	};
}

function createMachineDirectory(
	store: PersonLinkStore | null,
	link: OrganizationAdminLink,
	nextId: () => string,
	enabled: boolean,
): IslandStore<MachineDirectory> & {
	readonly load: () => void;
	readonly markUnavailable: () => void;
	readonly retry: () => void;
	readonly revoked: (enrollmentId: string) => void;
} {
	if (!store) {
		let generation = 0;
		const directory = createIslandStore<MachineDirectory>({ kind: 'loading' }, () => {
			return (): void => {
				generation++;
			};
		});
		async function reload(): Promise<void> {
			const current = ++generation;
			const result = await loadOrganizationMachinesPage({ link, nextId });
			if (current === generation)
				directory.publish(result.kind === 'loaded' ? result : machinePageFailure(result));
		}
		return {
			...directory,
			load: (): void => {
				if (enabled) void reload();
			},
			markUnavailable: (): void => {
				generation++;
				directory.publish({
					kind: 'unavailable',
					message: 'Machines could not be loaded right now. Try again.',
				});
			},
			retry: (): void => {
				directory.publish({ kind: 'loading' });
				void reload();
			},
			revoked: (enrollmentId: string): void => {
				const page = directory.getSnapshot();
				if (page.kind === 'loaded')
					directory.publish({
						...page,
						machines: page.machines.map((machine) =>
							machine.enrollmentId === enrollmentId ? { ...machine, state: 'revoked' } : machine,
						),
					});
				void reload();
			},
		};
	}

	const activeStore = store;
	const scope = activeStore.getSnapshot();
	const machinesKey = centralQueryKey(
		scope.sessionGeneration,
		scope.organizationId,
		'listOrganizationMachines',
		{ shape: 'admin-summary' },
	);
	let observer: QueryObserver<LoadedMachinesPage, Error> | null = null;
	let stopObserver: (() => void) | null = null;
	let active = false;
	let loadedRequested = false;

	function publishResult(
		result: ReturnType<QueryObserver<LoadedMachinesPage, Error>['getCurrentResult']>,
	): void {
		if (!active) return;
		if (isEvictedProtectedReadError(result.error)) {
			directory.publish({
				kind: 'unavailable',
				message: 'Machines could not be loaded right now. Try again.',
			});
			return;
		}
		if (result.error instanceof MachineSummaryError) {
			if (result.data !== undefined && !result.error.authority) directory.publish(result.data);
			else directory.publish(result.error.failure);
			return;
		}
		if (result.data !== undefined) directory.publish(result.data);
		else if (result.isError)
			directory.publish({
				kind: 'unavailable',
				message: 'Machines could not be loaded right now. Try again.',
			});
	}

	function attach(): QueryObserver<LoadedMachinesPage, Error> {
		if (observer !== null) return observer;
		const next = new QueryObserver<LoadedMachinesPage, Error>(activeStore.queryClient, {
			staleTime: 15_000,
			gcTime: 300_000,
			retry: false,
			networkMode: 'always',
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
			queryKey: machinesKey,
			queryFn: async (): Promise<LoadedMachinesPage> => {
				try {
					const result = await loadOrganizationMachinesPage({ link: activeStore.checked, nextId });
					if (result.kind === 'loaded') return result;
					throw new MachineSummaryError(
						machinePageFailure(result),
						result.kind === 'not-permitted' || result.kind === 'signed-out',
					);
				} catch (error) {
					if (error instanceof MachineSummaryError) throw error;
					if (error instanceof PersonLinkQueryFailure) {
						if (error.detail.kind === 'signed-out')
							throw new MachineSummaryError(machinePageFailure({ kind: 'signed-out' }), true);
						if (error.detail.kind === 'link-refused' && error.detail.reason.kind === 'notPermitted')
							throw new MachineSummaryError(machinePageFailure({ kind: 'not-permitted' }), true);
					}
					throw new MachineSummaryError(
						{ kind: 'unavailable', message: 'Machines could not be loaded right now. Try again.' },
						false,
					);
				}
			},
		});
		observer = next;
		stopObserver = next.subscribe(publishResult);
		publishResult(next.getCurrentResult());
		return next;
	}

	const directory = createIslandStore<MachineDirectory>({ kind: 'loading' }, () => {
		active = true;
		if (enabled && loadedRequested) attach();
		return (): void => {
			active = false;
			stopObserver?.();
			stopObserver = null;
			observer = null;
		};
	});

	return {
		...directory,
		load: (): void => {
			if (!enabled) return;
			loadedRequested = true;
			if (active) attach();
		},
		markUnavailable: (): void => {
			loadedRequested = false;
			directory.publish({
				kind: 'unavailable',
				message: 'Machines could not be loaded right now. Try again.',
			});
		},
		retry: (): void => {
			if (!enabled) return;
			loadedRequested = true;
			directory.publish({ kind: 'loading' });
			if (active) void attach().refetch({ cancelRefetch: false });
		},
		revoked: (enrollmentId: string): void => {
			const page = directory.getSnapshot();
			if (page.kind === 'loaded') {
				const optimistic: LoadedMachinesPage = {
					...page,
					machines: page.machines.map((machine) =>
						machine.enrollmentId === enrollmentId ? { ...machine, state: 'revoked' } : machine,
					),
				};
				directory.publish(optimistic);
				store.queryClient.setQueryData(machinesKey, optimistic);
			}
			if (active && enabled) {
				loadedRequested = true;
				void attach().refetch({ cancelRefetch: false });
			}
		},
	};
}

export interface OrganizationAdminProps {
	readonly machines?:
		| { readonly href: string; readonly onOpenMachines?: (() => void) | undefined }
		| undefined;
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly viewerPersonId?: string;
	/** The first create's operation ID, from the server's ID source. */
	readonly operationId: string;
	readonly showPeopleLink: boolean;
	/** The Workspaces sub-tab header titles the page, so the panel adds no `<h1>`. */
	readonly pageTitleFromHost?: boolean;
	readonly ports: OrganizationAdminPorts;
	readonly createDraft?: CreateWorkspaceDraftControl;
	readonly onWorkspacesChanged?: (
		workspaces: readonly OrganizationWorkspace[],
		meta?: {
			readonly complete: boolean;
			readonly hiddenWorkspaceIds: ReadonlySet<string>;
			readonly cleared?: boolean;
			readonly failureReason?: string;
		},
	) => void;
	/**
	 * The caller is an Org Owner: may self-join an unjoined workspace (R6) and sees every workspace
	 * (R8); anyone else sees only the workspaces they belong to. Used with the 0028 ports.
	 */
	readonly canJoinWorkspacesAsOwner?: boolean;
	/** Active organization members who could be added to a workspace; enables Add member. */
	readonly addMemberCandidates?: readonly WorkspaceMemberCandidate[];
	/**
	 * Resolves an exact email to one active organization member; enables Add member by email when
	 * no candidates are preloaded (the live page, for Org Owners and Workspace Managers alike).
	 */
	readonly lookupAddMemberCandidate?: (email: string) => Promise<WorkspaceMemberCandidateLookup>;
}

/**
 * B2's admin commands over the person's own C8 person link: list the organization's change
 * records and workspaces, create a workspace via the right Sheet, and revoke a machine enrollment.
 */
function OrganizationAdminContent(props: OrganizationAdminProps): ReactElement {
	const { ports, createDraft, onWorkspacesChanged } = props;
	const { nextId, reload } = ports;
	const store = usePersonLinkStore();
	const mounted = useRef(true);
	const [link] = useState<OrganizationAdminLink>(() => {
		if (!store) return createOrganizationAdminLink({ organizationId: props.organizationId, ports });
		return {
			...store.link,
			call: (request, confirm) => store.call(request, confirm, () => mounted.current),
		};
	});
	const [status, say] = useState('');
	const [statusTone, setStatusTone] = useState<'info' | 'destructive'>('info');
	const statusSource = useRef<'overview-load' | 'action' | null>(null);
	const [internalDraft] = useState<CreateWorkspaceDraftInput | null>(() =>
		createDraft !== undefined || typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [internalCreateSheetOpen, setInternalCreateSheetOpen] = useState(
		() => internalDraft !== null,
	);
	const [internalWorkspaceName, setInternalWorkspaceName] = useState(
		() => internalDraft?.name ?? '',
	);
	const [internalWorkspaceDescription, setInternalWorkspaceDescription] = useState(
		() => internalDraft?.description ?? '',
	);
	const createSheetOpen = createDraft !== undefined ? createDraft.open : internalCreateSheetOpen;
	const setCreateSheetOpen =
		createDraft !== undefined ? createDraft.onOpenChange : setInternalCreateSheetOpen;
	const workspaceName = createDraft !== undefined ? createDraft.name : internalWorkspaceName;
	const setWorkspaceName =
		createDraft !== undefined ? createDraft.onNameChange : setInternalWorkspaceName;
	const workspaceDescription =
		createDraft !== undefined ? createDraft.description : internalWorkspaceDescription;
	const setWorkspaceDescription =
		createDraft !== undefined ? createDraft.onDescriptionChange : setInternalWorkspaceDescription;
	const [creating, renderCreating] = useState(false);
	const [revokingId, setRevokingId] = useState<string | null>(null);
	const revoking = revokingId !== null;
	const revokeOperation: MachinesOperationState =
		revokingId === null ? { kind: 'idle' } : { kind: 'revoking', enrollmentId: revokingId };
	const [revokeInvalid, setRevokeInvalid] = useState(false);
	const [revokeInput, setRevokeInput] = useState('');
	const {
		shown: stepUpShown,
		request: requestConfirmation,
		finish: finishConfirmation,
	} = useConfirmationQueue();
	const [stepUpAction, setStepUpAction] = useState<string>();
	const [copiedWorkspaceId, setCopiedWorkspaceId] = useState<string | null>(null);
	const loadViewer = ports.loadViewerPersonId;
	const viewer = useMemo(
		() =>
			createIslandStore<string | undefined>(props.viewerPersonId, (publish) => {
				if (props.viewerPersonId === undefined && loadViewer)
					void loadViewer()
						.then(publish)
						.catch(() => {});
				return () => {};
			}),
		[props.viewerPersonId, loadViewer],
	);
	const viewerPersonId = useSyncExternalStore(
		viewer.subscribe,
		viewer.getSnapshot,
		viewer.getSnapshot,
	);
	/** Set once a directory listing loaded: the live 0028 ports start then, once per link. */
	const [directoryLoaded, setDirectoryLoaded] = useState(false);
	/** The latest listing for the live port, read when it is asked, never while rendering. */
	const [callerMembershipListing] = useState(() =>
		createIslandStore<ReturnType<ReadCallerMemberships>>({
			entries: [],
			coveredRange: fullDirectoryKeyRange,
		}),
	);
	/** Orders each directory read's start against each membership call answer (one shared count). */
	const [orderClock] = useState(createMembershipOrderClock);
	/** Where each loaded listing goes: the members controller's, unless a test injected the ports. */
	const applyDirectory = useRef<((snapshot: DirectorySnapshot) => void) | null>(null);
	const applyDirectoryPage = useRef<((snapshot: DirectorySnapshot) => void) | null>(null);
	const onWorkspacesChangedRef = useRef(onWorkspacesChanged);
	useImperativeHandle(onWorkspacesChangedRef, () => onWorkspacesChanged, [onWorkspacesChanged]);

	const operationId = useRef(props.operationId);
	const revokesInFlight = useRef(0);
	const reloadAfterRevoke = useRef(false);
	const unansweredRevoke = useRef<{
		readonly enrollmentId: string;
		readonly operationId: string;
	} | null>(null);
	const copyReset = useRef<{ timer: number | null; attempt: number }>({
		timer: null,
		attempt: 0,
	});

	const confirmSecondFactor = useCallback(
		(actionLabel?: string): Promise<boolean> => {
			setStepUpAction(actionLabel);
			return requestConfirmation();
		},
		[requestConfirmation],
	);
	const cancelPendingConfirmation = useCallback((): void => {
		finishConfirmation(false);
	}, [finishConfirmation]);
	const showMembershipStatus = useCallback(
		(message: string, tone: WorkspaceMembersStatusTone): void => {
			statusSource.current = 'action';
			setStatusTone(tone);
			say(message);
		},
		[],
	);
	const clearMatchingStatus = useCallback((message: string): void => {
		say((current) => {
			if (current !== message) return current;
			statusSource.current = null;
			return '';
		});
	}, []);

	const machinesEnabled = props.machines !== undefined;
	const directory = useMemo(
		() => createMachineDirectory(store, link, nextId, machinesEnabled),
		[store, link, nextId, machinesEnabled],
	);

	const overviewController = useMemo(
		() =>
			createOverviewLiveController({
				store,
				link,
				confirmSecondFactor,
				nextId,
				orderClock,
			}),
		[store, link, confirmSecondFactor, nextId, orderClock],
	);

	const subscribeOverview = useCallback(
		(notify: () => void) => {
			const unsubscribe = overviewController.subscribe(notify);
			if (internalDraft && readCreateWorkspaceDraftFromSearch(window.location.search) !== null) {
				window.history.replaceState(
					window.history.state,
					'',
					buildCleanedCreateWorkspaceUrl(window.location),
				);
			}
			const reset = copyReset.current;
			mounted.current = true;
			const stopOverview = overviewController.start({
				isMounted: () => mounted.current,
				onLoaded: ({ overview: loaded, startedAt, initial }): void => {
					if (statusSource.current === 'overview-load') {
						statusSource.current = null;
						say('');
					}
					if (initial && machinesEnabled) directory.load();
					const entries = callerMembershipsOfEntries(loaded.workspaceEntries);
					callerMembershipListing.publish({ entries, coveredRange: loaded.workspacesCoveredRange });
					setDirectoryLoaded(true);
					applyDirectory.current?.({
						entries,
						startedAt,
						coveredRange: loaded.workspacesCoveredRange,
					});
				},
				onInitialFailure: (failure): void => {
					if (machinesEnabled) directory.markUnavailable();
					statusSource.current = 'overview-load';
					setStatusTone('destructive');
					say(
						failure.kind === 'refused'
							? 'Switchboard could not load this information. Refresh to try again.'
							: 'Change records are unavailable. Refresh to try again.',
					);
					if (failure.kind === 'refused' && isPermissionOrAuthorityRefusal(failure.reason)) {
						onWorkspacesChangedRef.current?.([], {
							complete: false,
							hiddenWorkspaceIds: new Set(),
							cleared: true,
							failureReason: failure.reason,
						});
					}
				},
				onRefreshRefused: (failure, clearedWorkspaceIds): void => {
					if (machinesEnabled) directory.markUnavailable();
					callerMembershipListing.publish({ entries: [], coveredRange: fullDirectoryKeyRange });
					statusSource.current = 'overview-load';
					setStatusTone('destructive');
					say('Switchboard could not load this information. Refresh to try again.');
					onWorkspacesChangedRef.current?.([], {
						complete: false,
						hiddenWorkspaceIds: clearedWorkspaceIds,
						cleared: true,
						failureReason: failure.reason,
					});
				},
				onLoadMorePage: ({
					entries,
					startedAt,
					coveredRange,
					allEntries,
					allCoveredRange,
				}): void => {
					callerMembershipListing.publish({
						entries: callerMembershipsOfEntries(allEntries),
						coveredRange: allCoveredRange,
					});
					applyDirectoryPage.current?.({
						entries: callerMembershipsOfEntries(entries),
						startedAt,
						coveredRange,
					});
				},
				onLoadMoreFailure: (): void => {
					statusSource.current = 'action';
					setStatusTone('destructive');
					say('More workspaces could not be loaded right now. Try again.');
				},
			});
			return (): void => {
				mounted.current = false;
				stopOverview();
				unsubscribe();
				finishConfirmation(false);
				if (reset.timer !== null) window.clearTimeout(reset.timer);
				reset.timer = null;
				if (!store) link.close();
			};
		},
		[
			link,
			overviewController,
			store,
			internalDraft,
			finishConfirmation,
			machinesEnabled,
			directory,
			callerMembershipListing,
		],
	);

	const overviewSyncState = useSyncExternalStore(
		subscribeOverview,
		overviewController.getSnapshot,
		overviewController.getSnapshot,
	);
	const overview = overviewViewOf(overviewSyncState);
	const loadingMoreWorkspaces =
		overviewSyncState.kind === 'loading-more' || overviewSyncState.kind === 'refreshing-load-more';
	const handleLoadMoreWorkspaces = useCallback((): void => {
		overviewController.loadMore();
	}, [overviewController]);
	const workspacesPagination = useMemo(
		(): LoadMorePaginationProps | undefined =>
			overview.kind === 'loaded' && overview.nextWorkspacesCursor !== null
				? {
						hasMore: true,
						loadingMore: loadingMoreWorkspaces,
						onLoadMore: handleLoadMoreWorkspaces,
					}
				: undefined,
		[overview, loadingMoreWorkspaces, handleLoadMoreWorkspaces],
	);

	const machinesState = useSyncExternalStore(
		directory.subscribe,
		directory.getSnapshot,
		directory.getSnapshot,
	);

	const copyWorkspaceId = useCallback((workspaceId: string): void => {
		const reset = copyReset.current;
		reset.attempt += 1;
		const attempt = reset.attempt;
		void navigator.clipboard?.writeText(workspaceId).then(
			(): void => {
				if (!mounted.current || reset.attempt !== attempt) return;
				if (reset.timer !== null) window.clearTimeout(reset.timer);
				setCopiedWorkspaceId(workspaceId);
				reset.timer = window.setTimeout((): void => {
					reset.timer = null;
					setCopiedWorkspaceId(null);
				}, 1500);
			},
			(): void => {
				if (!mounted.current || reset.attempt !== attempt) return;
				if (reset.timer !== null) window.clearTimeout(reset.timer);
				reset.timer = null;
				setCopiedWorkspaceId(null);
			},
		);
	}, []);

	const handleCreateWorkspace = useCallback(
		async (input: { readonly name: string; readonly description: string }): Promise<void> => {
			statusSource.current = null;
			say('');
			renderCreating(true);
			const writeKey = 'createOrganizationWorkspace';
			const createId =
				store?.retainOperationId(
					writeKey,
					JSON.stringify([input.name, input.description]),
					operationId.current,
				) ?? operationId.current;
			let outcome: CreateWorkspaceOutcome;
			try {
				outcome = await createOrganizationWorkspace({
					link,
					confirmSecondFactor,
					body: {
						operationId: createId,
						name: input.name,
						description: input.description,
					},
				});
			} catch {
				outcome = { kind: 'unavailable' };
			}
			const keepCreateId =
				outcome.kind === 'unavailable' ||
				outcome.kind === 'name-in-use-unconfirmed' ||
				(outcome.kind === 'refused' && outcome.reason === 'centralFault');
			if (store && !keepCreateId) {
				store.clearRetainedOperationId(writeKey, createId);
				operationId.current = nextId();
			}
			if (!mounted.current) return;
			if (!store && (outcome.kind === 'name-in-use' || outcome.kind === 'conflict')) {
				operationId.current = nextId();
			}
			function showCreateResult(): void {
				statusSource.current = 'action';
				setStatusTone(outcome.kind === 'created' ? 'info' : 'destructive');
				say(createOutcomeWords(outcome));
				renderCreating(false);
				if (outcome.kind === 'created') setCreateSheetOpen(false);
			}
			// The status and closed sheet must be committed before the browser leaves.
			if (outcome.kind === 'created' && revokesInFlight.current === 0) {
				flushSync(showCreateResult);
				reload();
				return;
			}
			showCreateResult();
			if (outcome.kind === 'created') reloadAfterRevoke.current = true;
		},
		[store, link, confirmSecondFactor, setCreateSheetOpen, nextId, reload],
	);

	const handleRevokeEnrollment = useCallback(
		async (rawId: string): Promise<void> => {
			const enrollmentId = enrollmentIdSchema.safeParse(rawId.trim().toLowerCase());
			statusSource.current = null;
			say('');
			if (!enrollmentId.success) {
				setRevokeInvalid(true);
				return;
			}
			setRevokeInvalid(false);
			setRevokingId(enrollmentId.data);
			revokesInFlight.current += 1;
			const revokeOpId =
				unansweredRevoke.current?.enrollmentId === enrollmentId.data
					? unansweredRevoke.current.operationId
					: nextId();
			let outcome: RevokeMachineEnrollmentOutcome;
			try {
				outcome = await revokeOrganizationMachineEnrollment({
					link,
					confirmSecondFactor,
					body: { operationId: revokeOpId, enrollmentId: enrollmentId.data },
				});
			} catch {
				outcome = { kind: 'unavailable' };
			}
			if (!mounted.current) return;
			unansweredRevoke.current =
				outcome.kind === 'unavailable' ||
				(outcome.kind === 'refused' && outcome.reason === 'centralFault')
					? { enrollmentId: enrollmentId.data, operationId: revokeOpId }
					: null;
			const ended = outcome.kind === 'revoked' || outcome.kind === 'already-ended';
			if (machinesEnabled && ended) directory.revoked(enrollmentId.data);
			function showRevokeResult(): void {
				statusSource.current = 'action';
				setStatusTone(outcome.kind === 'revoked' ? 'info' : 'destructive');
				say(revokeOutcomeWords(outcome));
				if (outcome.kind === 'revoked') {
					setRevokeInput('');
				}
				setRevokingId(null);
			}
			revokesInFlight.current = Math.max(0, revokesInFlight.current - 1);
			if (revokesInFlight.current === 0 && reloadAfterRevoke.current) {
				reloadAfterRevoke.current = false;
				if (outcome.kind === 'revoked') {
					flushSync(showRevokeResult);
					reload();
					return;
				}
				showRevokeResult();
				overviewController.refresh();
				return;
			}
			showRevokeResult();
			if (outcome.kind === 'revoked' || (machinesEnabled && ended)) {
				overviewController.refresh();
			}
		},
		[nextId, reload, machinesEnabled, directory, link, confirmSecondFactor, overviewController],
	);

	const handleCreateSheetOpenChange = useCallback(
		(open: boolean): void => {
			setCreateSheetOpen(open);
			if (!open) cancelPendingConfirmation();
		},
		[setCreateSheetOpen, cancelPendingConfirmation],
	);

	const workspaces: readonly OrganizationWorkspace[] =
		overview.kind === 'loaded' ? overview.workspaces : noWorkspaces;
	const stepUp = stepUpShown ? (
		<StepUpConfirmation
			{...(stepUpAction ? { heading: workspaceConfirmationHeading(stepUpAction) } : {})}
			verify={ports.verifySecondFactor}
			{...(ports.confirmPasskey === undefined ? {} : { confirmPasskey: ports.confirmPasskey })}
			finish={finishConfirmation}
		/>
	) : undefined;
	// Injected 0028 ports (a test's scripted central) take precedence, both or neither. Otherwise the
	// page's own link carries both frames once the directory listing loaded: its entries already name
	// the caller's memberships, so no call is sent for them. The ports stay the same for the link,
	// so a re-read never tears down an open sheet; each re-read's memberships reach the controller.
	const injectedWorkspacePorts =
		ports.workspaceMembershipPort !== undefined || ports.workspaceJoinRequestPort !== undefined;
	const readCallerMemberships = callerMembershipListing.getSnapshot;
	const liveWorkspacePorts = useMemo((): PersonLinkWorkspacePorts | undefined => {
		if (injectedWorkspacePorts || !directoryLoaded) return undefined;
		return createPersonLinkWorkspacePorts({
			link,
			readCallerMemberships,
			store,
			confirmSecondFactor,
		});
	}, [
		injectedWorkspacePorts,
		link,
		directoryLoaded,
		store,
		confirmSecondFactor,
		readCallerMemberships,
	]);
	const membership = useWorkspaceMembersController({
		store,
		membershipPort: injectedWorkspacePorts
			? ports.workspaceMembershipPort
			: liveWorkspacePorts?.membershipPort,
		joinRequestPort: injectedWorkspacePorts
			? ports.workspaceJoinRequestPort
			: liveWorkspacePorts?.joinRequestPort,
		orderClock,
		workspaces,
		viewerPersonId,
		canJoinAsOwner: props.canJoinWorkspacesAsOwner === true,
		confirmSecondFactor: liveWorkspacePorts?.confirmSecondFactor ?? confirmSecondFactor,
		nextId: nextId,
		stepUpSlot: stepUp,
		onStatus: showMembershipStatus,
		onClearStatus: clearMatchingStatus,
		cancelSecondFactor: cancelPendingConfirmation,
		...(props.addMemberCandidates === undefined
			? {}
			: { addMemberCandidates: props.addMemberCandidates }),
		...(props.lookupAddMemberCandidate === undefined
			? {}
			: { lookupAddMemberCandidate: props.lookupAddMemberCandidate }),
	});
	const { visibleWorkspaces } = membership;
	useImperativeHandle(
		injectedWorkspacePorts ? null : applyDirectory,
		() => membership.applyDirectorySnapshot,
		[membership.applyDirectorySnapshot],
	);
	useImperativeHandle(
		injectedWorkspacePorts ? null : applyDirectoryPage,
		() => membership.applyDirectoryPage,
		[membership.applyDirectoryPage],
	);
	// R8: a workspace hidden from this caller leaves the change records entirely (name and ID),
	// judged by its membership, so a refreshed directory that omits it never brings them back.
	const auditRows = useMemo(
		() =>
			auditChangeRowsOf({
				records: changeRecordsVisibleWith(
					overview.kind === 'loaded' ? overview.records : [],
					membership.hiddenWorkspaceIds,
				),
				workspaces: visibleWorkspaces,
				viewerPersonId,
				organizationId: props.organizationId,
				organizationName: props.organizationName,
			}),
		[
			overview,
			membership.hiddenWorkspaceIds,
			visibleWorkspaces,
			viewerPersonId,
			props.organizationId,
			props.organizationName,
		],
	);
	const overviewLoaded = overview.kind === 'loaded';
	const complete = overviewLoaded && overview.nextWorkspacesCursor === null;
	const publishWorkspaces = useCallback(
		(items: readonly OrganizationWorkspace[]): void => {
			onWorkspacesChanged?.(items, { complete, hiddenWorkspaceIds: membership.hiddenWorkspaceIds });
		},
		[onWorkspacesChanged, complete, membership.hiddenWorkspaceIds],
	);
	usePublishedValue(visibleWorkspaces, overviewLoaded ? publishWorkspaces : undefined);
	const panelWorkspaces = useMemo(
		() =>
			visibleWorkspaces.map((ws) => ({
				id: ws.workspaceId,
				name: ws.name,
				description: ws.description,
				status: ws.state,
			})),
		[visibleWorkspaces],
	);

	const onCreateWorkspace = useCallback(
		(input: { readonly name: string; readonly description: string }): void => {
			void handleCreateWorkspace(input);
		},
		[handleCreateWorkspace],
	);

	return (
		<WorkspacesPanel
			organizationName={props.organizationName}
			showPeopleLink={props.showPeopleLink}
			pageTitleFromHost={props.pageTitleFromHost === true}
			loading={overview.kind === 'loading'}
			statusMessage={status}
			statusTone={statusTone}
			copiedWorkspaceId={copiedWorkspaceId}
			stepUpSlot={membership.membersSheetOpen ? undefined : stepUp}
			{...membership.panelProps}
			workspaces={panelWorkspaces}
			workspacesPagination={workspacesPagination}
			audit={auditRows}
			auditRestricted={overview.kind === 'loaded' && overview.auditAccess === 'restricted'}
			overviewUnavailable={overview.kind === 'refused' || overview.kind === 'unavailable'}
			createSheetOpen={createSheetOpen}
			onCreateSheetOpenChange={handleCreateSheetOpenChange}
			workspaceNameValue={workspaceName}
			onWorkspaceNameChange={setWorkspaceName}
			workspaceDescriptionValue={workspaceDescription}
			onWorkspaceDescriptionChange={setWorkspaceDescription}
			creatingWorkspace={creating}
			onCreateWorkspace={onCreateWorkspace}
			onCopyWorkspaceId={copyWorkspaceId}
			{...(props.machines === undefined
				? {
						machineRevoke: {
							value: revokeInput,
							onValueChange: setRevokeInput,
							revoking,
							invalid: revokeInvalid,
							validate: (candidate): boolean =>
								enrollmentIdSchema.safeParse(candidate.trim().toLowerCase()).success,
							onClearInvalid: (): void => {
								setRevokeInvalid(false);
							},
							onSubmit: (enrollmentId): void => {
								void handleRevokeEnrollment(enrollmentId);
							},
						},
					}
				: {
						machinesSummary: {
							view: summaryOf(machinesState),
							machinesHref: props.machines.href,
							onOpenMachines: props.machines.onOpenMachines,
						},
						machineRevokePicker: {
							machines: machinesState.kind === 'loaded' ? machinesState.machines : [],
							loading: machinesState.kind === 'loading',
							unavailableMessage:
								machinesState.kind === 'unavailable' ? machinesState.message : null,
							authority: { kind: 'can_manage' },
							operation: revokeOperation,
							allowManualEnrollmentId: true,
							validateManualId: (candidate: string): boolean =>
								enrollmentIdSchema.safeParse(candidate.trim().toLowerCase()).success,
							onRetryLoad: directory.retry,
							onRevoke: (enrollmentId: string): void => {
								void handleRevokeEnrollment(enrollmentId);
							},
						},
					})}
		/>
	);
}

/** A different organization gets a fresh link; cleanup closes the old one. */
export function OrganizationAdmin(props: OrganizationAdminProps): ReactElement {
	return <OrganizationAdminContent key={props.organizationId} {...props} />;
}
