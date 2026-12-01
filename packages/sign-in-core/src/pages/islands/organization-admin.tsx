/** @jsxImportSource react */
import {
	Button,
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
	Field,
	FieldDescription,
	FieldLabel,
	Input,
	Skeleton,
} from '@agent-collaboration/tool-access-ui/server';
import { Textarea } from '@agent-collaboration/tool-access-ui/ui/textarea';
import { Check, Copy } from 'lucide-react';
import * as React from 'react';
import { z } from 'zod';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
import {
	createOrganizationAdminLink,
	createOrganizationWorkspace,
	loadOrganizationAdminOverview,
	revokeOrganizationMachineEnrollment,
	type ConfirmSecondFactor,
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

const changeRecordKindLabels: Readonly<Record<AuditRecord['kind'], string>> = {
	organizationProvisioned: 'Organization provisioned',
	stampRenewed: 'Stamp renewed',
	workspaceCreated: 'Workspace created',
	machineEnrolled: 'Machine enrolled',
	machineRevoked: 'Machine revoked',
	machineExpired: 'Machine expired',
	machineAllowanceChanged: 'Machine allowance changed',
};

/** One change record's parts, each with its owner-readable label. The line joins the parts. */
function changeRecordParts(record: AuditRecord): {
	readonly time: string;
	readonly kindLabel: string;
	readonly subject: string;
	/** Leads with a space, as the line reads: `… <subject> by <person> (<permission>)`. */
	readonly origin: string;
	readonly originLabel: string;
} {
	return {
		time: new Date(record.createdAtMillis).toISOString(),
		kindLabel: changeRecordKindLabels[record.kind],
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
		originLabel:
			record.origin.kind === 'person'
				? `Person ${record.origin.personId} · ${record.origin.permissionChecked}`
				: record.origin.kind === 'automatic'
					? 'Automatic (Central)'
					: 'Sign-in provisioning',
	};
}

/** One change record as a line: when, what, which subject, and on whose authority. */
export function describeChangeRecord(record: AuditRecord): string {
	const parts = changeRecordParts(record);
	return `${parts.time} ${record.kind} ${parts.subject}${parts.origin}`;
}

/**
 * One change record laid out by part. Its text is exactly `describeChangeRecord`'s line, which
 * the host proof reads; the readable labels are each part's tooltip.
 */
function ChangeRecordLine(props: { readonly record: AuditRecord }): React.ReactElement {
	const { record } = props;
	const parts = changeRecordParts(record);
	return (
		<li className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2">
			<time dateTime={parts.time} title={parts.time} className="text-faint-foreground">
				{parts.time}
			</time>{' '}
			<span
				title={parts.kindLabel}
				className="rounded bg-accent px-1.5 py-0.5 font-sans font-medium text-foreground"
			>
				{record.kind}
			</span>{' '}
			<span className="break-all text-muted-foreground">{parts.subject}</span>
			<span title={parts.originLabel} className="font-sans text-muted-foreground">
				{parts.origin}
			</span>
		</li>
	);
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

/** The overview as the page shows it: a load in flight shows placeholders, not empty lists. */
type OverviewView = { readonly kind: 'loading' } | OrganizationAdminOverview;

/** Fixed-height placeholders shown beside an empty list while the overview loads. */
function ListPlaceholder(props: {
	readonly label: string;
	readonly rowClassName: string;
}): React.ReactElement {
	return (
		<div
			aria-busy="true"
			aria-label={props.label}
			className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input"
		>
			{[0, 1].map((row) => (
				<div key={row} className={props.rowClassName}>
					<Skeleton className="h-4 w-2/3" />
				</div>
			))}
		</div>
	);
}

const enrollmentIdSchema = z.uuidv7();

/**
 * Revokes one machine enrollment by its ID. A revoke that got no answer keeps its operation ID,
 * so trying the same enrollment again cannot revoke twice; any answer settles it.
 */
function RevokeMachineEnrollment(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
	readonly say: (words: string) => void;
	readonly onStarted: () => void;
	readonly onSettled: (outcome: RevokeMachineEnrollmentOutcome) => void;
	readonly isMounted: () => boolean;
}): React.ReactElement {
	const [revoking, setRevoking] = React.useState(false);
	const [invalid, setInvalid] = React.useState(false);
	const unanswered = React.useRef<{
		readonly enrollmentId: string;
		readonly operationId: string;
	} | null>(null);

	async function submitRevoke(form: HTMLFormElement): Promise<void> {
		const entered = new FormData(form).get('enrollmentId');
		const enrollmentId = enrollmentIdSchema.safeParse(
			typeof entered === 'string' ? entered.trim().toLowerCase() : '',
		);
		props.say('');
		if (!enrollmentId.success) {
			setInvalid(true);
			return;
		}
		setInvalid(false);
		setRevoking(true);
		props.onStarted();
		const operationId =
			unanswered.current?.enrollmentId === enrollmentId.data
				? unanswered.current.operationId
				: props.nextId();
		let outcome: RevokeMachineEnrollmentOutcome;
		try {
			outcome = await revokeOrganizationMachineEnrollment({
				link: props.link,
				confirmSecondFactor: props.confirmSecondFactor,
				body: { operationId, enrollmentId: enrollmentId.data },
			});
		} catch {
			outcome = { kind: 'unavailable' };
		}
		if (!props.isMounted()) return;
		unanswered.current =
			outcome.kind === 'unavailable' ? { enrollmentId: enrollmentId.data, operationId } : null;
		props.say(revokeOutcomeWords(outcome));
		setRevoking(false);
		if (outcome.kind === 'revoked') form.reset();
		props.onSettled(outcome);
	}

	return (
		<section aria-labelledby="revoke-machine-heading" className="flex min-w-0 flex-col gap-3">
			<h2 id="revoke-machine-heading" className="text-sm font-semibold text-foreground">
				Revoke a machine enrollment
			</h2>
			<form
				id="revoke-machine"
				noValidate
				className="flex flex-col gap-3"
				onSubmit={(event: React.FormEvent<HTMLFormElement>): void => {
					event.preventDefault();
					void submitRevoke(event.currentTarget);
				}}
			>
				<Field>
					<FieldLabel htmlFor="revoke-enrollment-id">Enrollment ID</FieldLabel>
					<Input
						id="revoke-enrollment-id"
						name="enrollmentId"
						autoComplete="off"
						spellCheck={false}
						className="font-mono"
						aria-invalid={invalid}
						aria-describedby="revoke-enrollment-id-help"
						disabled={revoking}
						onChange={(): void => setInvalid(false)}
						required
					/>
					<FieldDescription id="revoke-enrollment-id-help">
						{invalid
							? 'Enter the enrollment ID exactly as shown in its change record.'
							: 'The machine stops working in this organization once central revokes it.'}
					</FieldDescription>
				</Field>
				<Button type="submit" variant="destructive" disabled={revoking}>
					{revoking ? 'Revoking…' : 'Revoke machine'}
				</Button>
			</form>
		</section>
	);
}

export interface OrganizationAdminProps {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	/** The first create's operation ID, from the server's ID source. */
	readonly operationId: string;
	readonly showPeopleLink: boolean;
	readonly ports: OrganizationAdminPorts;
}

/**
 * B2's admin commands over the person's own C8 person link: list the organization's change
 * records and the workspaces they created, create a workspace and revoke a machine enrollment.
 * It holds no token or key; the browser's session cookie and Origin open the link. On
 * `secondFactorRequired` it runs sign-in's confirmation (a passkey where offered, an app code or a
 * recovery code), then retries that one action once on a new link; a cancelled or failed
 * confirmation sends nothing more.
 */
function OrganizationAdminContent(props: OrganizationAdminProps): React.ReactElement {
	const { ports } = props;
	const [link] = React.useState<OrganizationAdminLink>(() =>
		createOrganizationAdminLink({ organizationId: props.organizationId, ports }),
	);
	const [status, say] = React.useState('');
	const [overview, renderOverview] = React.useState<OverviewView>({ kind: 'loading' });
	const [creating, renderCreating] = React.useState(false);
	const [stepUpShown, renderStepUp] = React.useState(false);
	const [reloadPendingCommit, setReloadPendingCommit] = React.useState(false);
	const [copiedWorkspaceId, setCopiedWorkspaceId] = React.useState<string | null>(null);
	/**
	 * Kept across retries after no answer, including a `nameInUse` whose follow-up lookup got none;
	 * replaced once central settled a create `nameInUse` or `conflict`, since a corrected request
	 * under the same ID is a conflict by design.
	 */
	const operationId = React.useRef(props.operationId);
	/** Every call waiting on the one shown confirmation; its answer settles them all. */
	const pendingConfirmations = React.useRef<((confirmed: boolean) => void)[]>([]);
	/** Defers a workspace-create reload until any overlapping machine revoke settles on Central. */
	const revokesInFlight = React.useRef(0);
	const reloadAfterRevoke = React.useRef(false);
	/** The pending reset of the copied-ID mark and latest attempt counter; one holder for the component's life. */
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
	/**
	 * Shows an overview answer. A reread after a change keeps the lists shown until it has new ones,
	 * and one that fails leaves them and the change's own words in place.
	 */
	function showOverview(read: OrganizationAdminOverview, reread: boolean): void {
		if (!mounted.current || (reread && read.kind !== 'loaded')) return;
		renderOverview(read);
		switch (read.kind) {
			case 'loaded':
				return;
			case 'refused':
				say(`Central refused: ${read.reason}`);
				return;
			case 'unavailable':
				say('Change records are unavailable.');
				return;
			default:
				read satisfies never;
		}
	}

	React.useEffect(() => {
		mounted.current = true;
		// The one list for this component's life: it is drained, never replaced.
		const waiting = pendingConfirmations.current;
		void fetchOverview().then((read): void => showOverview(read, false));
		return (): void => {
			mounted.current = false;
			for (const resolve of waiting.splice(0)) resolve(false);
			link.close();
		};
	}, [link, fetchOverview]);

	React.useEffect(() => {
		if (!reloadPendingCommit) return;
		ports.reload();
	}, [reloadPendingCommit, ports]);

	React.useEffect(() => {
		const reset = copyReset.current;
		return (): void => {
			if (reset.timer !== null) window.clearTimeout(reset.timer);
			reset.timer = null;
		};
	}, []);

	/** Marks an ID copied only once the clipboard took it; clears the mark on rejection or after a moment. */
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

	async function submitCreate(form: HTMLFormElement): Promise<void> {
		const fields = new FormData(form);
		const name = fields.get('name');
		const description = fields.get('description');
		say('');
		renderCreating(true);
		let outcome: CreateWorkspaceOutcome;
		try {
			outcome = await createOrganizationWorkspace({
				link,
				confirmSecondFactor,
				body: {
					operationId: operationId.current,
					name: typeof name === 'string' ? name : '',
					description: typeof description === 'string' ? description : '',
				},
			});
		} catch {
			outcome = { kind: 'unavailable' };
		}
		if (!mounted.current) return;
		if (outcome.kind === 'name-in-use' || outcome.kind === 'conflict')
			operationId.current = ports.nextId();
		say(createOutcomeWords(outcome));
		renderCreating(false);
		if (outcome.kind === 'created') {
			if (revokesInFlight.current > 0) reloadAfterRevoke.current = true;
			else ports.reload();
		}
	}

	function handleRevokeStarted(): void {
		revokesInFlight.current += 1;
	}

	function handleRevokeSettled(outcome: RevokeMachineEnrollmentOutcome): void {
		revokesInFlight.current = Math.max(0, revokesInFlight.current - 1);
		if (revokesInFlight.current === 0 && reloadAfterRevoke.current) {
			reloadAfterRevoke.current = false;
			if (outcome.kind === 'revoked') {
				setReloadPendingCommit(true);
				return;
			}
			// Keep a non-revoked error/status message visible while refreshing the new workspace.
			void fetchOverview().then((read): void => showOverview(read, true));
			return;
		}
		if (outcome.kind === 'revoked')
			void fetchOverview().then((read): void => showOverview(read, true));
	}

	const records = overview.kind === 'loaded' ? overview.records : [];
	const workspaces: readonly OrganizationWorkspace[] =
		overview.kind === 'loaded' ? overview.workspaces : [];
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle className="break-words">{props.organizationName}</CardTitle>
				{props.showPeopleLink && (
					<CardDescription>
						<a href="/people">People</a>
					</CardDescription>
				)}
			</CardHeader>
			<CardContent className="flex min-w-0 flex-col gap-6">
				<p id="status" role="status" aria-live="polite" className="text-sm empty:hidden">
					{status}
				</p>
				{stepUpShown && (
					<StepUpConfirmation
						verify={ports.verifySecondFactor}
						{...(ports.confirmPasskey === undefined
							? {}
							: { confirmPasskey: ports.confirmPasskey })}
						finish={finishConfirmation}
					/>
				)}
				<section aria-labelledby="create-workspace-heading" className="flex flex-col gap-3">
					<h2 id="create-workspace-heading" className="text-sm font-medium">
						Create a workspace
					</h2>
					<form
						id="create-workspace"
						className="flex flex-col gap-3"
						onSubmit={(event: React.FormEvent<HTMLFormElement>): void => {
							event.preventDefault();
							void submitCreate(event.currentTarget);
						}}
					>
						<Field>
							<FieldLabel htmlFor="workspace-name">Name</FieldLabel>
							<Input id="workspace-name" name="name" maxLength={256} required />
						</Field>
						<Field>
							<FieldLabel htmlFor="workspace-description">Description</FieldLabel>
							<Textarea id="workspace-description" name="description" maxLength={2048} />
						</Field>
						<Button type="submit" disabled={creating}>
							Create workspace
						</Button>
					</form>
				</section>
				<section aria-labelledby="workspaces-heading" className="min-w-0">
					<h2 id="workspaces-heading" className="mb-3 text-sm font-semibold text-foreground">
						Workspaces
					</h2>
					{overview.kind === 'loading' && (
						<ListPlaceholder
							label="Loading workspaces"
							rowClassName="flex h-10 items-center px-3.5"
						/>
					)}
					<ul
						id="workspaces"
						className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input text-sm empty:hidden"
					>
						{workspaces.map((workspace) => (
							<li
								key={workspace.workspaceId}
								className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2.5 break-words"
							>
								<span className="font-medium text-foreground">{`${workspace.name} (${workspace.state})`}</span>
								<button
									type="button"
									aria-label={`Copy workspace ID ${workspace.workspaceId}`}
									title="Copy workspace ID"
									onClick={(): void => copyWorkspaceId(workspace.workspaceId)}
									className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs text-faint-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<code>{workspace.workspaceId}</code>
									{copiedWorkspaceId === workspace.workspaceId ? (
										<Check aria-hidden="true" className="size-3.5 text-positive" />
									) : (
										<Copy aria-hidden="true" className="size-3.5" />
									)}
								</button>
							</li>
						))}
					</ul>
				</section>
				<RevokeMachineEnrollment
					link={link}
					confirmSecondFactor={confirmSecondFactor}
					nextId={ports.nextId}
					say={say}
					onStarted={handleRevokeStarted}
					onSettled={handleRevokeSettled}
					isMounted={(): boolean => mounted.current}
				/>
				<section aria-labelledby="change-records-heading" className="min-w-0">
					<h2 id="change-records-heading" className="mb-3 text-sm font-semibold text-foreground">
						Change records
					</h2>
					{overview.kind === 'loading' && (
						<ListPlaceholder
							label="Loading change records"
							rowClassName="flex h-8 items-center px-3.5"
						/>
					)}
					<ul
						id="change-records"
						className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input font-mono text-xs break-all text-muted-foreground empty:hidden"
					>
						{records.map((record) => (
							<ChangeRecordLine key={record.id} record={record} />
						))}
					</ul>
				</section>
			</CardContent>
		</Card>
	);
}

/** A different organization gets a fresh link; cleanup closes the old one. */
export function OrganizationAdmin(props: OrganizationAdminProps): React.ReactElement {
	return <OrganizationAdminContent key={props.organizationId} {...props} />;
}
