/** @jsxImportSource react */
import {
	Button,
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
	Field,
	FieldLabel,
	Input,
} from '@agent-collaboration/tool-access-ui/server';
import { Textarea } from '@agent-collaboration/tool-access-ui/ui/textarea';
import { Check, Copy, ShieldCheck } from 'lucide-react';
import * as React from 'react';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
import {
	createOrganizationAdminLink,
	createOrganizationWorkspace,
	loadOrganizationAdminOverview,
	type CreateWorkspaceOutcome,
	type OrganizationAdminLink,
	type OrganizationAdminPorts,
	type SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	AuditRecord,
	OrganizationWorkspace,
} from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** One change record as a line: when, what, which subject, and on whose authority. */
export function describeChangeRecord(record: AuditRecord): string {
	const subject =
		record.kind === 'machineAllowanceChanged'
			? `${record.machineId} ${record.workspaceId} (${record.state})`
			: record.targetId;
	const origin =
		record.origin.kind === 'person'
			? ` by ${record.origin.personId} (${record.origin.permissionChecked})`
			: record.origin.kind === 'automatic'
				? ' automatically in Central'
				: ' by sign-in';
	return `${new Date(record.createdAtMillis).toISOString()} ${record.kind} ${subject}${origin}`;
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

interface StepUpProps {
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	readonly finish: (confirmed: boolean) => void;
}

/** Sign-in's own app-code or recovery-code confirmation with pending & inline error feedback. */
function StepUpConfirmation(props: StepUpProps): React.ReactElement {
	const [verifyingFactor, setVerifyingFactor] = React.useState<SecondFactorCode['factor'] | null>(
		null,
	);
	const [error, setError] = React.useState('');
	const mounted = React.useRef(true);
	React.useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);
	const verifying = verifyingFactor !== null;

	function submitter(
		factor: SecondFactorCode['factor'],
	): (event: React.FormEvent<HTMLFormElement>) => void {
		return (event: React.FormEvent<HTMLFormElement>): void => {
			event.preventDefault();
			if (verifying) return;
			const code = new FormData(event.currentTarget).get('code');
			setError('');
			setVerifyingFactor(factor);
			void props.verify({ factor, code: typeof code === 'string' ? code : '' }).then(
				(confirmed): void => {
					if (!mounted.current) return;
					if (confirmed) {
						props.finish(true);
						return;
					}
					setVerifyingFactor(null);
					setError("That code wasn't accepted. Check the code and try again, or cancel.");
				},
				(): void => {
					if (!mounted.current) return;
					setVerifyingFactor(null);
					setError("Couldn't confirm right now. Try again, or cancel.");
				},
			);
		};
	}
	return (
		<section
			id="step-up"
			aria-labelledby="step-up-heading"
			aria-busy={verifying}
			className="flex flex-col gap-3 rounded-lg border border-warning-border bg-input p-4"
		>
			<div className="flex items-center gap-2">
				<ShieldCheck aria-hidden="true" className="size-4 text-warning" />
				<h2 id="step-up-heading" className="text-sm font-semibold text-foreground">
					Confirm it's you
				</h2>
			</div>
			<p className="text-sm text-muted-foreground">
				Central needs a recent confirmation for this change.
			</p>
			{error !== '' && (
				<p id="step-up-error" role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			<form id="step-up-app" onSubmit={submitter('app')} className="flex flex-col gap-2">
				<Field>
					<FieldLabel htmlFor="step-up-app-code">App code</FieldLabel>
					<Input
						id="step-up-app-code"
						name="code"
						inputMode="numeric"
						autoComplete="one-time-code"
						disabled={verifying}
						required
					/>
				</Field>
				<Button type="submit" disabled={verifying}>
					{verifyingFactor === 'app' ? 'Confirming…' : 'Confirm app'}
				</Button>
			</form>
			<form id="step-up-recovery" onSubmit={submitter('recovery')} className="flex flex-col gap-2">
				<Field>
					<FieldLabel htmlFor="step-up-recovery-code">Recovery code</FieldLabel>
					<Input
						id="step-up-recovery-code"
						name="code"
						autoComplete="off"
						disabled={verifying}
						required
					/>
				</Field>
				<Button type="submit" variant="outline" disabled={verifying}>
					{verifyingFactor === 'recovery' ? 'Confirming…' : 'Use recovery code'}
				</Button>
			</form>
			<Button
				type="button"
				id="step-up-cancel"
				variant="ghost"
				disabled={verifying}
				onClick={(): void => props.finish(false)}
			>
				Cancel
			</Button>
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
 * records and the workspaces they created, and create a workspace. It holds no token or key;
 * the browser's session cookie and Origin open the link. On `secondFactorRequired` it runs the
 * app-code or recovery-code confirmation, then retries that one action once on a new link; a
 * cancelled or failed confirmation sends nothing more.
 */
function OrganizationAdminContent(props: OrganizationAdminProps): React.ReactElement {
	const { ports } = props;
	const [link] = React.useState<OrganizationAdminLink>(() =>
		createOrganizationAdminLink({ organizationId: props.organizationId, ports }),
	);
	const [status, say] = React.useState('');
	const [records, renderRecords] = React.useState<readonly AuditRecord[]>([]);
	const [workspaces, renderWorkspaces] = React.useState<readonly OrganizationWorkspace[]>([]);
	const [creating, renderCreating] = React.useState(false);
	const [stepUpShown, renderStepUp] = React.useState(false);
	const [copiedWorkspaceId, setCopiedWorkspaceId] = React.useState<string | null>(null);
	/**
	 * Kept across retries after no answer, including a `nameInUse` whose follow-up lookup got none;
	 * replaced once central settled a create `nameInUse` or `conflict`, since a corrected request
	 * under the same ID is a conflict by design.
	 */
	const operationId = React.useRef(props.operationId);
	const pendingConfirmation = React.useRef<((confirmed: boolean) => void) | null>(null);
	const mounted = React.useRef(true);

	const confirmSecondFactor = React.useCallback(
		(): Promise<boolean> =>
			new Promise<boolean>((resolve): void => {
				pendingConfirmation.current = resolve;
				renderStepUp(true);
			}),
		[],
	);
	function finishConfirmation(confirmed: boolean): void {
		const resolve = pendingConfirmation.current;
		pendingConfirmation.current = null;
		renderStepUp(false);
		resolve?.(confirmed);
	}

	React.useEffect(() => {
		mounted.current = true;
		void loadOrganizationAdminOverview({ link, confirmSecondFactor, nextId: ports.nextId })
			.catch((): { readonly kind: 'unavailable' } => ({ kind: 'unavailable' }))
			.then((overview): void => {
				if (!mounted.current) return;
				switch (overview.kind) {
					case 'loaded':
						renderRecords(overview.records);
						renderWorkspaces(overview.workspaces);
						return;
					case 'refused':
						say(`Central refused: ${overview.reason}`);
						return;
					case 'unavailable':
						say('Change records are unavailable.');
						return;
					default:
						overview satisfies never;
				}
			});
		return (): void => {
			mounted.current = false;
			pendingConfirmation.current?.(false);
			pendingConfirmation.current = null;
			link.close();
		};
	}, [link, confirmSecondFactor, ports.nextId]);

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
		if (outcome.kind === 'created') ports.reload();
	}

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
					<StepUpConfirmation verify={ports.verifySecondFactor} finish={finishConfirmation} />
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
					<ul
						id="workspaces"
						className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input text-sm empty:hidden"
					>
						{workspaces.map((workspace) => (
							<li
								key={workspace.workspaceId}
								className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2.5 break-words"
							>
								<span className="font-medium text-foreground">{`${workspace.name} (${workspace.state})`}</span>
								<button
									type="button"
									aria-label={`Copy workspace ID ${workspace.workspaceId}`}
									title="Copy workspace ID"
									onClick={(): void => {
										void navigator.clipboard?.writeText(workspace.workspaceId).catch(() => {});
										setCopiedWorkspaceId(workspace.workspaceId);
										window.setTimeout(() => {
											setCopiedWorkspaceId((prev) =>
												prev === workspace.workspaceId ? null : prev,
											);
										}, 1500);
									}}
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
				<section aria-labelledby="change-records-heading" className="min-w-0">
					<h2 id="change-records-heading" className="mb-3 text-sm font-semibold text-foreground">
						Change records
					</h2>
					<ul
						id="change-records"
						className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input font-mono text-xs break-all text-muted-foreground empty:hidden"
					>
						{records.map((record) => (
							<li key={record.id} className="px-3.5 py-2">
								{describeChangeRecord(record)}
							</li>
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
