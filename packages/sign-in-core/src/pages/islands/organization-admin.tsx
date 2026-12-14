/** @jsxImportSource react */
import {
	WorkspacesPanel,
	type WorkspaceMemberCandidate,
	type WorkspaceMemberCandidateLookup,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import * as React from 'react';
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

export interface OrganizationAdminProps {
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
function OrganizationAdminContent(props: OrganizationAdminProps): React.ReactElement {
	const { ports, createDraft, onWorkspacesChanged } = props;
	const store = usePersonLinkStore();
	const mounted = React.useRef(true);
	const [link] = React.useState<OrganizationAdminLink>(() => {
		if (!store) return createOrganizationAdminLink({ organizationId: props.organizationId, ports });
		return {
			...store.link,
			call: (request, confirm) => store.call(request, confirm, () => mounted.current),
		};
	});
	const [status, say] = React.useState('');
	const [statusTone, setStatusTone] = React.useState<'info' | 'destructive'>('info');
	const [overview, renderOverview] = React.useState<OverviewView>({ kind: 'loading' });
	const [internalDraft] = React.useState<CreateWorkspaceDraftInput | null>(() =>
		createDraft !== undefined || typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [internalCreateSheetOpen, setInternalCreateSheetOpen] = React.useState(
		() => internalDraft !== null,
	);
	const [internalWorkspaceName, setInternalWorkspaceName] = React.useState(
		() => internalDraft?.name ?? '',
	);
	const [internalWorkspaceDescription, setInternalWorkspaceDescription] = React.useState(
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
	const [creating, renderCreating] = React.useState(false);
	const [revoking, setRevoking] = React.useState(false);
	const [revokeInvalid, setRevokeInvalid] = React.useState(false);
	const [revokeInput, setRevokeInput] = React.useState('');
	const [stepUpShown, renderStepUp] = React.useState(false);
	const [stepUpAction, setStepUpAction] = React.useState<string>();
	const [reloadPendingCommit, setReloadPendingCommit] = React.useState(false);
	const [copiedWorkspaceId, setCopiedWorkspaceId] = React.useState<string | null>(null);
	const [viewerPersonId, setViewerPersonId] = React.useState<string | undefined>(
		props.viewerPersonId,
	);
	/** Set once a directory listing loaded: the live 0028 ports start then, once per link. */
	const [directoryLoaded, setDirectoryLoaded] = React.useState(false);
	/** The latest listing for the live port, read when it is asked, never while rendering. */
	const latestListedMemberships = React.useRef<readonly CallerMembershipEntry[]>([]);
	/** Orders each directory read's start against each membership call answer (one shared count). */
	const [orderClock] = React.useState(createMembershipOrderClock);
	/** Where each loaded listing goes: the members controller's, unless a test injected the ports. */
	const applyDirectory = React.useRef<((snapshot: DirectorySnapshot) => void) | undefined>(
		undefined,
	);
	/** When the overview read now shown started; only a read that started later replaces it. */
	const latestOverviewStartedAt = React.useRef(0);

	const operationId = React.useRef(props.operationId);
	const pendingConfirmations = React.useRef<((confirmed: boolean) => void)[]>([]);
	const revokesInFlight = React.useRef(0);
	const reloadAfterRevoke = React.useRef(false);
	const unansweredRevoke = React.useRef<{
		readonly enrollmentId: string;
		readonly operationId: string;
	} | null>(null);
	const copyReset = React.useRef<{ timer: number | null; attempt: number }>({
		timer: null,
		attempt: 0,
	});
	const onWorkspacesChangedRef = React.useRef(onWorkspacesChanged);
	React.useEffect(() => {
		onWorkspacesChangedRef.current = onWorkspacesChanged;
	}, [onWorkspacesChanged]);

	const confirmSecondFactor = React.useCallback((actionLabel?: string): Promise<boolean> => {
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

	const showMembershipStatus = React.useCallback(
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

	const fetchOverview = React.useCallback((): Promise<StartedOverview> => {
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

	const showOverview = React.useCallback(
		({ read, startedAt }: StartedOverview, reread: boolean): void => {
			if (!mounted.current || (reread && read.kind !== 'loaded')) return;
			// An overview read that started before the one shown is older: its records, workspaces and
			// memberships are dropped together, so the page never mixes two reads.
			if (startedAt <= latestOverviewStartedAt.current) return;
			latestOverviewStartedAt.current = startedAt;
			renderOverview(read);
			switch (read.kind) {
				case 'loaded': {
					const entries = callerMembershipsOfEntries(read.workspaceEntries);
					latestListedMemberships.current = entries;
					setDirectoryLoaded(true);
					applyDirectory.current?.({ entries, startedAt });
					// The shell hears the visible list from the effect below (R8), not every workspace.
					return;
				}
				case 'refused':
					setStatusTone('destructive');
					say(`Central refused: ${read.reason}`);
					return;
				case 'unavailable':
					setStatusTone('destructive');
					say('Change records are unavailable.');
					return;
				default:
					read satisfies never;
			}
		},
		[],
	);

	React.useEffect(() => {
		mounted.current = true;
		const waiting = pendingConfirmations.current;
		void fetchOverview().then((started): void => showOverview(started, false));
		return (): void => {
			mounted.current = false;
			for (const resolve of waiting.splice(0)) resolve(false);
			if (!store) link.close();
		};
	}, [link, fetchOverview, showOverview, store]);

	React.useEffect(() => {
		const loadViewer = ports.loadViewerPersonId;
		if (props.viewerPersonId !== undefined || loadViewer === undefined) return;
		let cancelled = false;
		void loadViewer()
			.then((personId): void => {
				if (!cancelled) setViewerPersonId(personId);
			})
			.catch((): void => {});
		return (): void => {
			cancelled = true;
		};
	}, [ports.loadViewerPersonId, props.viewerPersonId]);

	React.useEffect(() => {
		if (!reloadPendingCommit) return;
		ports.reload();
	}, [reloadPendingCommit, ports]);

	React.useEffect(() => {
		if (
			createDraft !== undefined ||
			typeof window === 'undefined' ||
			readCreateWorkspaceDraftFromSearch(window.location.search) === null
		) {
			return;
		}
		window.history.replaceState(
			window.history.state,
			'',
			buildCleanedCreateWorkspaceUrl(window.location),
		);
	}, [createDraft]);

	React.useEffect(() => {
		const reset = copyReset.current;
		return (): void => {
			if (reset.timer !== null) window.clearTimeout(reset.timer);
			reset.timer = null;
		};
	}, []);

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
		if (store && outcome.kind !== 'unavailable' && outcome.kind !== 'name-in-use-unconfirmed') {
			store.clearRetainedOperationId(writeKey, createId);
			operationId.current = ports.nextId();
		}
		if (!mounted.current) return;
		if (!store && (outcome.kind === 'name-in-use' || outcome.kind === 'conflict')) {
			operationId.current = ports.nextId();
		}
		setStatusTone(outcome.kind === 'created' ? 'info' : 'destructive');
		say(createOutcomeWords(outcome));
		renderCreating(false);
		if (outcome.kind === 'created') {
			setCreateSheetOpen(false);
			if (revokesInFlight.current > 0) reloadAfterRevoke.current = true;
			else setReloadPendingCommit(true);
		}
	}

	async function handleRevokeEnrollment(rawId: string): Promise<void> {
		const enrollmentId = enrollmentIdSchema.safeParse(rawId.trim().toLowerCase());
		say('');
		if (!enrollmentId.success) {
			setRevokeInvalid(true);
			return;
		}
		setRevokeInvalid(false);
		setRevoking(true);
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
			outcome.kind === 'unavailable'
				? { enrollmentId: enrollmentId.data, operationId: revokeOpId }
				: null;
		setStatusTone(outcome.kind === 'revoked' ? 'info' : 'destructive');
		say(revokeOutcomeWords(outcome));
		if (outcome.kind === 'revoked') {
			setRevokeInput('');
		}
		setRevoking(false);
		revokesInFlight.current = Math.max(0, revokesInFlight.current - 1);
		if (revokesInFlight.current === 0 && reloadAfterRevoke.current) {
			reloadAfterRevoke.current = false;
			if (outcome.kind === 'revoked') {
				setReloadPendingCommit(true);
				return;
			}
			void fetchOverview().then((started): void => showOverview(started, true));
			return;
		}
		if (outcome.kind === 'revoked') {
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
	const liveWorkspacePorts = React.useMemo((): PersonLinkWorkspacePorts | undefined => {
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
	React.useEffect(() => {
		// Each render's controller, so a listing that loads later reaches its current closures.
		applyDirectory.current = injectedWorkspacePorts ? undefined : membership.applyDirectorySnapshot;
	});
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
	React.useEffect(() => {
		// Each loaded list, and again whenever a workspace is hidden from a non-owner.
		if (overviewLoaded) onWorkspacesChangedRef.current?.(visibleWorkspaces);
	}, [overviewLoaded, visibleWorkspaces]);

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
			machineRevoke={{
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
			}}
		/>
	);
}

/** A different organization gets a fresh link; cleanup closes the old one. */
export function OrganizationAdmin(props: OrganizationAdminProps): React.ReactElement {
	return <OrganizationAdminContent key={props.organizationId} {...props} />;
}
