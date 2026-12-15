/** @jsxImportSource react */
import {
	WorkspacesPanel,
	type WorkspacesMachinesSummaryView,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import type { MachinesOperationState } from '@agent-collaboration/switchboard-auth-ui/machines';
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
	createOrganizationWorkspace,
	loadOrganizationAdminOverview,
	revokeOrganizationMachineEnrollment,
	type CreateWorkspaceOutcome,
	type OrganizationAdminLink,
	type OrganizationAdminOverview,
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
	type CallerMembershipEntry,
	type DirectorySnapshot,
} from '#sign-in-core/pages/islands/workspace-members-view-model';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	buildCleanedCreateWorkspaceUrl,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
} from './create-workspace-draft-url';
import { createIslandStore, usePublishedValue, type IslandStore } from './island-subscriptions';
import {
	createOutcomeWords,
	revokeOutcomeWords,
	workspaceConfirmationHeading,
} from './organization-admin-outcomes';
import {
	organizationAdminOverviewQueryOptions,
	PersonLinkQueryFailure,
} from './person-link-query-factories';
import { usePersonLinkStore } from './person-link-store';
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

type OverviewView = { readonly kind: 'loading' } | OrganizationAdminOverview;

/** One overview read, and when it started on the page's membership order clock. */
interface StartedOverview {
	readonly read: OrganizationAdminOverview;
	readonly startedAt: number;
}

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
	| Extract<MachinesPage, { kind: 'loaded' | 'unavailable' }>;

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
	link: OrganizationAdminLink,
	nextId: () => string,
	enabled: boolean,
): IslandStore<MachineDirectory> & {
	readonly load: () => void;
	readonly markUnavailable: () => void;
	readonly retry: () => void;
	readonly revoked: (enrollmentId: string) => void;
} {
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
	readonly onWorkspacesChanged?: (workspaces: readonly OrganizationWorkspace[]) => void;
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
	const [overviewStore] = useState(() => createIslandStore<OverviewView>({ kind: 'loading' }));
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
	const [stepUpShown, renderStepUp] = useState(false);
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
	const latestListedMemberships = useRef<readonly CallerMembershipEntry[]>([]);
	/** Orders each directory read's start against each membership call answer (one shared count). */
	const [orderClock] = useState(createMembershipOrderClock);
	/** Where each loaded listing goes: the members controller's, unless a test injected the ports. */
	const applyDirectory = useRef<((snapshot: DirectorySnapshot) => void) | null>(null);
	/** When the overview read now shown started; only a read that started later replaces it. */
	const latestOverviewStartedAt = useRef(0);

	const operationId = useRef(props.operationId);
	const pendingConfirmations = useRef<((confirmed: boolean) => void)[]>([]);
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

	const confirmSecondFactor = useCallback((actionLabel?: string): Promise<boolean> => {
		// After unmount nobody can answer a prompt: decline at once so no retry is sent.
		if (!mounted.current) return Promise.resolve(false);
		return new Promise<boolean>((resolve): void => {
			pendingConfirmations.current.push(resolve);
			setStepUpAction(actionLabel);
			renderStepUp(true);
		});
	}, []);

	/** Declines a waiting step-up, judged by the waiting promises, not the rendered prompt. */
	function cancelPendingConfirmation(): void {
		if (pendingConfirmations.current.length > 0) finishConfirmation(false);
	}

	const showMembershipStatus = useCallback(
		(message: string, tone: WorkspaceMembersStatusTone): void => {
			setStatusTone(tone);
			say(message);
		},
		[],
	);

	function finishConfirmation(confirmed: boolean): void {
		const toSettle = pendingConfirmations.current.splice(0);
		renderStepUp(false);
		for (const resolve of toSettle) resolve(confirmed);
	}

	const fetchOverview = useCallback((): Promise<StartedOverview> => {
		// Stamped when the read starts: a membership answer after this is newer than its listing.
		const startedAt = orderClock.next();
		const input = { link, confirmSecondFactor, nextId: ports.nextId };
		return (
			store
				? store.queryClient.fetchQuery(organizationAdminOverviewQueryOptions({ ...input, store }))
				: loadOrganizationAdminOverview(input)
		)
			.catch((error: unknown): OrganizationAdminOverview => {
				if (error instanceof PersonLinkQueryFailure && error.detail.kind === 'link-refused')
					return { kind: 'refused', reason: error.detail.reason.kind };
				return { kind: 'unavailable' };
			})
			.then((read): StartedOverview => ({ read, startedAt }));
	}, [link, confirmSecondFactor, ports.nextId, orderClock, store]);

	const machinesEnabled = props.machines !== undefined;
	const directory = useMemo(
		() => createMachineDirectory(link, ports.nextId, machinesEnabled),
		[link, ports.nextId, machinesEnabled],
	);

	const showOverview = useCallback(
		({ read, startedAt }: StartedOverview, reread: boolean): void => {
			if (!mounted.current || (reread && read.kind !== 'loaded')) return;
			// An overview read that started before the one shown is older: its records, workspaces and
			// memberships are dropped together, so the page never mixes two reads.
			if (startedAt <= latestOverviewStartedAt.current) return;
			latestOverviewStartedAt.current = startedAt;
			overviewStore.publish(read);
			// A failed overview must not trigger another link mint. Revocation owns its own refresh.
			const initialMachinesLoad = !reread && machinesEnabled;
			switch (read.kind) {
				case 'loaded': {
					if (initialMachinesLoad) directory.load();
					const entries = callerMembershipsOfEntries(read.workspaceEntries);
					latestListedMemberships.current = entries;
					setDirectoryLoaded(true);
					applyDirectory.current?.({ entries, startedAt });
					// The shell hears the visible list from the committed view (R8), not every workspace.
					return;
				}
				case 'refused':
					if (initialMachinesLoad) directory.markUnavailable();
					setStatusTone('destructive');
					say(`Central refused: ${read.reason}`);
					return;
				case 'unavailable':
					if (initialMachinesLoad) directory.markUnavailable();
					setStatusTone('destructive');
					say('Change records are unavailable.');
					return;
				default:
					read satisfies never;
			}
		},
		[overviewStore, machinesEnabled, directory],
	);

	const subscribeOverview = useCallback(
		(notify: () => void) => {
			const unsubscribe = overviewStore.subscribe(notify);
			if (internalDraft && readCreateWorkspaceDraftFromSearch(window.location.search) !== null) {
				window.history.replaceState(
					window.history.state,
					'',
					buildCleanedCreateWorkspaceUrl(window.location),
				);
			}
			const reset = copyReset.current;
			mounted.current = true;
			const waiting = pendingConfirmations.current;
			void fetchOverview().then((started): void => showOverview(started, false));
			return (): void => {
				mounted.current = false;
				unsubscribe();
				for (const resolve of waiting.splice(0)) resolve(false);
				if (reset.timer !== null) window.clearTimeout(reset.timer);
				reset.timer = null;
				if (!store) link.close();
			};
		},
		[link, fetchOverview, showOverview, store, internalDraft, overviewStore],
	);

	const overview = useSyncExternalStore(
		subscribeOverview,
		overviewStore.getSnapshot,
		overviewStore.getSnapshot,
	);

	const machinesState = useSyncExternalStore(
		directory.subscribe,
		directory.getSnapshot,
		directory.getSnapshot,
	);

	function copyWorkspaceId(workspaceId: string): void {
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
	}

	async function handleCreateWorkspace(input: {
		readonly name: string;
		readonly description: string;
	}): Promise<void> {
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
			operationId.current = ports.nextId();
		}
		if (!mounted.current) return;
		if (!store && (outcome.kind === 'name-in-use' || outcome.kind === 'conflict')) {
			operationId.current = ports.nextId();
		}
		function showCreateResult(): void {
			setStatusTone(outcome.kind === 'created' ? 'info' : 'destructive');
			say(createOutcomeWords(outcome));
			renderCreating(false);
			if (outcome.kind === 'created') setCreateSheetOpen(false);
		}
		// The status and closed sheet must be committed before the browser leaves.
		if (outcome.kind === 'created' && revokesInFlight.current === 0) {
			flushSync(showCreateResult);
			ports.reload();
			return;
		}
		showCreateResult();
		if (outcome.kind === 'created') reloadAfterRevoke.current = true;
	}

	async function handleRevokeEnrollment(rawId: string): Promise<void> {
		const enrollmentId = enrollmentIdSchema.safeParse(rawId.trim().toLowerCase());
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
				: ports.nextId();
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
				ports.reload();
				return;
			}
			showRevokeResult();
			void fetchOverview().then((started): void => showOverview(started, true));
			return;
		}
		showRevokeResult();
		if (outcome.kind === 'revoked' || (machinesEnabled && ended)) {
			void fetchOverview().then((started): void => showOverview(started, true));
		}
	}

	function handleCreateSheetOpenChange(open: boolean): void {
		setCreateSheetOpen(open);
		if (!open) cancelPendingConfirmation();
	}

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
	const liveWorkspacePorts = useMemo((): PersonLinkWorkspacePorts | undefined => {
		if (injectedWorkspacePorts || !directoryLoaded) return undefined;
		const readCallerMemberships: ReadCallerMemberships = () => latestListedMemberships.current;
		return createPersonLinkWorkspacePorts({
			link,
			readCallerMemberships,
			store,
			confirmSecondFactor,
		});
	}, [injectedWorkspacePorts, link, directoryLoaded, store, confirmSecondFactor]);
	const membership = useWorkspaceMembersController({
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
		nextId: ports.nextId,
		stepUpSlot: stepUp,
		onStatus: showMembershipStatus,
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
	// R8: a workspace hidden from this caller leaves the change records entirely (name and ID),
	// judged by its membership, so a refreshed directory that omits it never brings them back.
	const auditRows = auditChangeRowsOf({
		records: changeRecordsVisibleWith(
			overview.kind === 'loaded' ? overview.records : [],
			membership.hiddenWorkspaceIds,
		),
		workspaces: visibleWorkspaces,
		viewerPersonId,
		organizationId: props.organizationId,
		organizationName: props.organizationName,
	});
	const overviewLoaded = overview.kind === 'loaded';
	usePublishedValue(visibleWorkspaces, overviewLoaded ? onWorkspacesChanged : undefined);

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
			workspaces={visibleWorkspaces.map((ws) => ({
				id: ws.workspaceId,
				name: ws.name,
				description: ws.description,
				status: ws.state,
			}))}
			audit={auditRows}
			auditRestricted={overview.kind === 'loaded' && overview.auditAccess === 'restricted'}
			createSheetOpen={createSheetOpen}
			onCreateSheetOpenChange={handleCreateSheetOpenChange}
			workspaceNameValue={workspaceName}
			onWorkspaceNameChange={setWorkspaceName}
			workspaceDescriptionValue={workspaceDescription}
			onWorkspaceDescriptionChange={setWorkspaceDescription}
			creatingWorkspace={creating}
			onCreateWorkspace={(input): void => {
				void handleCreateWorkspace(input);
			}}
			onCopyWorkspaceId={copyWorkspaceId}
			{...(props.machines === undefined
				? {
						machineRevoke: {
							value: revokeInput,
							onValueChange: setRevokeInput,
							revoking,
							invalid: revokeInvalid,
							requireConfirmation: true,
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
