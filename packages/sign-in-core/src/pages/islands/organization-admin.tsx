/** @jsxImportSource react */
import { WorkspacesPanel, type AuditChangeRow } from '@agent-collaboration/switchboard-auth-ui';
import * as React from 'react';
import { z } from 'zod';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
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
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';
import type {
	AuditRecord,
	OrganizationWorkspace,
} from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

function eventLabelFor(kind: AuditRecord['kind']): string {
	switch (kind) {
		case 'organizationProvisioned':
			return 'Organization provisioned';
		case 'workspaceCreated':
			return 'Workspace created';
		case 'machineEnrolled':
			return 'Machine enrolled';
		case 'machineAllowanceChanged':
			return 'Machine allowance changed';
		case 'machineRevoked':
			return 'Machine revoked';
		case 'machineExpired':
			return 'Machine expired';
		case 'stampRenewed':
			return 'Stamp renewed';
		default:
			return kind satisfies never;
	}
}

const auditDateFormatter = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeStyle: 'short',
});

function formatAuditTime(createdAtMillis: number): string {
	const date = new Date(createdAtMillis);
	if (Number.isNaN(date.getTime())) return '';
	return auditDateFormatter.format(date);
}

function formatShortId(id: string): string {
	const trimmed = id.trim();
	return trimmed.length > 12 ? `…${trimmed.slice(-8)}` : trimmed;
}

function resolveAuditActor(
	origin: AuditRecord['origin'],
	viewerPersonId: string | undefined,
): { readonly actor: string; readonly actorResolved: boolean } {
	if (origin.kind === 'automatic') {
		return { actor: 'Central (automatic)', actorResolved: true };
	}
	if (origin.kind === 'signInProvisioning') {
		return { actor: 'Sign-in provisioning', actorResolved: true };
	}
	if (viewerPersonId !== undefined && origin.personId === viewerPersonId) {
		return { actor: 'You', actorResolved: true };
	}
	return {
		actor: formatShortId(origin.personId),
		actorResolved: false,
	};
}

function changeRecordParts(record: AuditRecord): {
	readonly time: string;
	readonly displayTime: string;
	readonly actor: string;
	readonly actorLabel: string;
	readonly eventLabel: string;
	readonly subject: string;
	readonly origin: string;
} {
	return {
		time: new Date(record.createdAtMillis).toISOString(),
		displayTime: formatAuditTime(record.createdAtMillis),
		actor:
			record.origin.kind === 'person'
				? record.origin.personId
				: record.origin.kind === 'automatic'
					? 'Central (automatic)'
					: 'Sign-in provisioning',
		actorLabel:
			record.origin.kind === 'person'
				? `Person ${record.origin.personId} · ${record.origin.permissionChecked}`
				: record.origin.kind === 'automatic'
					? 'Automatic in Central'
					: 'Sign-in provisioning',
		eventLabel: eventLabelFor(record.kind),
		subject:
			record.kind === 'machineAllowanceChanged'
				? `${record.machineId} ${record.workspaceId} (${record.state})`
				: record.targetId,
		origin:
			record.origin.kind === 'person'
				? ` by ${record.origin.personId} (${record.origin.permissionChecked})`
				: record.origin.kind === 'automatic'
					? ' automatically in Central'
					: ' by sign-in',
	};
}

/** One change record as a line: when, what, which subject, and on whose authority. */
export function describeChangeRecord(record: AuditRecord): string {
	const parts = changeRecordParts(record);
	return `${parts.time} ${record.kind} ${parts.subject}${parts.origin}`;
}

function createOutcomeWords(outcome: CreateWorkspaceOutcome): string {
	switch (outcome.kind) {
		case 'created':
			return fleetAdminCreateWords.created;
		case 'name-in-use':
			return fleetAdminCreateWords.nameInUse;
		case 'name-in-use-unconfirmed':
			return 'Central could not confirm whether this request already created the workspace. Try again; it will not create two.';
		case 'conflict':
			return fleetAdminCreateWords.conflict;
		case 'refused':
			return `Central refused: ${outcome.reason}`;
		case 'not-confirmed':
			return 'Not confirmed; nothing was sent.';
		case 'unavailable':
			return 'Central is unavailable. Try again.';
		default:
			return outcome satisfies never;
	}
}

function revokeOutcomeWords(outcome: RevokeMachineEnrollmentOutcome): string {
	switch (outcome.kind) {
		case 'revoked':
			return 'Machine enrollment revoked.';
		case 'not-found':
			return 'No active enrollment matched that ID.';
		case 'already-ended':
			return 'That machine enrollment was already ended.';
		case 'refused':
			return `Central refused: ${outcome.reason}`;
		case 'not-confirmed':
			return 'Not confirmed; nothing was sent.';
		case 'unavailable':
			return 'Central is unavailable. Try again.';
		default:
			return outcome satisfies never;
	}
}

type OverviewView = { readonly kind: 'loading' } | OrganizationAdminOverview;

const enrollmentIdSchema = z.uuidv7();

export interface CreateWorkspaceDraftInput {
	readonly name: string;
	readonly description: string;
}

export interface CreateWorkspaceDraftControl {
	readonly open: boolean;
	readonly name: string;
	readonly description: string;
	readonly onOpenChange: (open: boolean) => void;
	readonly onNameChange: (value: string) => void;
	readonly onDescriptionChange: (value: string) => void;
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

export interface OrganizationAdminProps {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	/** The first create's operation ID, from the server's ID source. */
	readonly operationId: string;
	readonly showPeopleLink: boolean;
	readonly ports: OrganizationAdminPorts;
	readonly createDraft?: CreateWorkspaceDraftControl;
	readonly onWorkspacesChanged?: (workspaces: readonly OrganizationWorkspace[]) => void;
}

/**
 * B2's admin commands over the person's own C8 person link: list the organization's change
 * records and workspaces, create a workspace via the right Sheet, and revoke a machine enrollment.
 */
function OrganizationAdminContent(props: OrganizationAdminProps): React.ReactElement {
	const { ports, createDraft, onWorkspacesChanged } = props;
	const [link] = React.useState<OrganizationAdminLink>(() =>
		createOrganizationAdminLink({ organizationId: props.organizationId, ports }),
	);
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
	const [reloadPendingCommit, setReloadPendingCommit] = React.useState(false);
	const [copiedWorkspaceId, setCopiedWorkspaceId] = React.useState<string | null>(null);
	const [viewerPersonId, setViewerPersonId] = React.useState<string | undefined>(undefined);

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
	const mounted = React.useRef(true);

	const confirmSecondFactor = React.useCallback(
		(): Promise<boolean> =>
			new Promise<boolean>((resolve): void => {
				pendingConfirmations.current.push(resolve);
				renderStepUp(true);
			}),
		[],
	);

	function finishConfirmation(confirmed: boolean): void {
		const toSettle = pendingConfirmations.current.splice(0);
		renderStepUp(false);
		for (const resolve of toSettle) resolve(confirmed);
	}

	const fetchOverview = React.useCallback(
		(): Promise<OrganizationAdminOverview> =>
			loadOrganizationAdminOverview({ link, confirmSecondFactor, nextId: ports.nextId }).catch(
				(): OrganizationAdminOverview => ({ kind: 'unavailable' }),
			),
		[link, confirmSecondFactor, ports.nextId],
	);

	const showOverview = React.useCallback(
		(read: OrganizationAdminOverview, reread: boolean): void => {
			if (!mounted.current || (reread && read.kind !== 'loaded')) return;
			renderOverview(read);
			switch (read.kind) {
				case 'loaded':
					onWorkspacesChanged?.(read.workspaces);
					return;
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
		[onWorkspacesChanged],
	);

	React.useEffect(() => {
		mounted.current = true;
		const waiting = pendingConfirmations.current;
		void fetchOverview().then((read): void => showOverview(read, false));
		return (): void => {
			mounted.current = false;
			for (const resolve of waiting.splice(0)) resolve(false);
			link.close();
		};
	}, [link, fetchOverview, showOverview]);

	React.useEffect(() => {
		const loadViewer = ports.loadViewerPersonId;
		if (loadViewer === undefined) return;
		let cancelled = false;
		void loadViewer()
			.then((personId): void => {
				if (!cancelled) setViewerPersonId(personId);
			})
			.catch((): void => {});
		return (): void => {
			cancelled = true;
		};
	}, [ports.loadViewerPersonId]);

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
		let outcome: CreateWorkspaceOutcome;
		try {
			outcome = await createOrganizationWorkspace({
				link,
				confirmSecondFactor,
				body: {
					operationId: operationId.current,
					name: input.name,
					description: input.description,
				},
			});
		} catch {
			outcome = { kind: 'unavailable' };
		}
		if (!mounted.current) return;
		if (outcome.kind === 'name-in-use' || outcome.kind === 'conflict') {
			operationId.current = ports.nextId();
		}
		setStatusTone(outcome.kind === 'created' ? 'info' : 'destructive');
		say(createOutcomeWords(outcome));
		renderCreating(false);
		if (outcome.kind === 'created') {
			setCreateSheetOpen(false);
			if (revokesInFlight.current > 0) reloadAfterRevoke.current = true;
			else ports.reload();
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
			void fetchOverview().then((read): void => showOverview(read, true));
			return;
		}
		if (outcome.kind === 'revoked') {
			void fetchOverview().then((read): void => showOverview(read, true));
		}
	}

	function handleCreateSheetOpenChange(open: boolean): void {
		setCreateSheetOpen(open);
		if (!open && stepUpShown) {
			finishConfirmation(false);
		}
	}

	const records = overview.kind === 'loaded' ? overview.records : [];
	const workspaces: readonly OrganizationWorkspace[] =
		overview.kind === 'loaded' ? overview.workspaces : [];

	const workspaceNameById = new Map(
		workspaces.map((workspace) => [workspace.workspaceId, workspace.name]),
	);
	const auditRows: readonly AuditChangeRow[] = records.map((record) => {
		const parts = changeRecordParts(record);
		const resolvedActor = resolveAuditActor(record.origin, viewerPersonId);
		const target =
			record.kind === 'machineAllowanceChanged'
				? `${record.machineId} · ${workspaceNameById.get(record.workspaceId) ?? record.workspaceId} (${record.state})`
				: (workspaceNameById.get(record.targetId) ??
					(record.targetId === props.organizationId ? props.organizationName : record.targetId));
		return {
			id: record.id,
			when: parts.displayTime,
			whenIso: parts.time,
			actor: resolvedActor.actor,
			actorTitle: parts.actorLabel,
			actorResolved: resolvedActor.actorResolved,
			change: parts.eventLabel,
			changeTitle: parts.eventLabel,
			target,
			targetTitle: parts.subject,
			fullLine: describeChangeRecord(record),
		};
	});

	return (
		<WorkspacesPanel
			organizationName={props.organizationName}
			showPeopleLink={props.showPeopleLink}
			loading={overview.kind === 'loading'}
			statusMessage={status}
			statusTone={statusTone}
			copiedWorkspaceId={copiedWorkspaceId}
			stepUpSlot={
				stepUpShown ? (
					<StepUpConfirmation
						verify={ports.verifySecondFactor}
						{...(ports.confirmPasskey === undefined
							? {}
							: { confirmPasskey: ports.confirmPasskey })}
						finish={finishConfirmation}
					/>
				) : undefined
			}
			workspaces={workspaces.map((ws) => ({
				id: ws.workspaceId,
				name: ws.name,
				description: ws.description,
				status: ws.state,
			}))}
			audit={auditRows}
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
