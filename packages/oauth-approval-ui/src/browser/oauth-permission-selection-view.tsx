import {
	Alert,
	AlertDescription,
	AlertTitle,
	Badge,
	Button,
	Card,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui';
import { AlertCircleIcon, Link2Icon, SparklesIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import type {
	OAuthApplicationChoiceModel,
	OAuthApprovalPageModel,
	OAuthPermissionFieldError,
} from '../contracts.js';
import {
	permissionSelectionSummary,
	resolvePermissionSelectionMode,
} from '../permission-selection-summary.js';

export type PermissionSelectionModel = Extract<
	OAuthApprovalPageModel,
	{ readonly kind: 'permission-selection' }
>;

type SelectionMode = 'off' | 'recommended' | 'custom';

interface AppSelectionState {
	readonly mode: SelectionMode;
	readonly selectedGroupIds: readonly string[];
}

function initialSelectionFor(application: OAuthApplicationChoiceModel): AppSelectionState {
	const mode = resolvePermissionSelectionMode(application);
	const selectedGroupIds =
		application.selectionMode === undefined && mode === 'off'
			? [...application.recommendedGroupIds]
			: [...application.selectedGroupIds];
	return { mode, selectedGroupIds };
}

function countSelectedForSummary(
	application: OAuthApplicationChoiceModel,
	selection: AppSelectionState,
): number {
	if (selection.mode === 'off') return 0;
	if (selection.mode === 'recommended') return application.recommendedGroupIds.length;
	return application.groups.filter(
		(group) => group.offered && selection.selectedGroupIds.includes(group.groupId),
	).length;
}

function PermissionApplicationSection(props: {
	readonly application: OAuthApplicationChoiceModel;
	readonly selection: AppSelectionState;
	readonly errors: readonly OAuthPermissionFieldError[];
	readonly onModeChange: (mode: SelectionMode) => void;
	readonly onToggleGroup: (groupId: string, checked: boolean) => void;
}): ReactElement {
	const { application, selection } = props;
	const recommended = new Set(application.recommendedGroupIds);
	const selected = new Set(selection.selectedGroupIds);
	const suggested = new Set(application.suggestedGroupIds ?? []);
	const serviceIds = [...new Set(application.groups.map((group) => group.serviceId))];
	const recommendedLabels = application.groups
		.filter((group) => recommended.has(group.groupId))
		.map((group) => group.label)
		.join(', ');
	const suggestedLabels = application.groups
		.filter((group) => suggested.has(group.groupId))
		.map((group) => group.label)
		.join(', ');

	return (
		<Card padding="md">
			<section
				data-permission-application=""
				aria-labelledby={`application-${application.applicationId}`}
				className="flex flex-col gap-4"
			>
				<div className="flex flex-col gap-1">
					<h2
						id={`application-${application.applicationId}`}
						className="text-base font-semibold tracking-tight text-foreground"
					>
						{application.label}
					</h2>
					<p className="text-xs text-muted-foreground">{application.description}</p>
				</div>

				<fieldset className="flex flex-col gap-2">
					<legend className="mb-1.5 text-xs font-medium text-muted-foreground">
						Access selection
					</legend>
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						{(['off', 'recommended', 'custom'] as const).map((mode) => (
							<label
								key={mode}
								className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border border-border-subtle bg-input px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-border"
							>
								<input
									type="radio"
									name={`mode.${application.applicationId}`}
									value={mode}
									checked={selection.mode === mode}
									onChange={(): void => {
										props.onModeChange(mode);
									}}
									required
								/>
								<span>
									{mode === 'off' ? 'Off' : mode === 'recommended' ? 'Recommended' : 'Custom'}
								</span>
							</label>
						))}
					</div>
				</fieldset>

				<div className="flex flex-col gap-1 text-xs text-muted-foreground">
					<p>Recommended: {recommendedLabels || 'No access'}.</p>
					<p>Custom starts with the selections below. Choose Custom to use your edits.</p>
				</div>

				{application.suggestedGroupIds !== undefined ? (
					<Alert variant="info">
						<SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary-text" aria-hidden="true" />
						<div>
							<AlertTitle>Suggested by agent</AlertTitle>
							<AlertDescription>
								Agent suggestions are advisory. You decide. Suggested:{' '}
								{suggestedLabels || 'No offered groups'}.
							</AlertDescription>
						</div>
					</Alert>
				) : null}

				<div className="flex flex-col gap-3">
					{serviceIds.map((serviceId) => {
						const fieldError = props.errors.find(
							(error) =>
								error.applicationId === application.applicationId && error.serviceId === serviceId,
						);
						const fieldErrorId = `permission-error-${application.applicationId}-${serviceId}`;
						return (
							<fieldset
								key={serviceId}
								aria-describedby={fieldError === undefined ? undefined : fieldErrorId}
								className="flex flex-col gap-2"
							>
								<legend className="mb-1.5 font-mono text-xs font-medium uppercase tracking-wider text-faint-foreground">
									{serviceId}
								</legend>
								{application.groups
									.filter((group) => group.serviceId === serviceId)
									.map((group) => (
										<label
											key={group.groupId}
											className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-3 transition-colors hover:border-border"
										>
											<div className="flex min-w-0 flex-col gap-1">
												<div className="flex flex-wrap items-center gap-1.5">
													<span className="text-sm font-medium text-foreground">
														{group.label}
														{group.offered ? '' : ' — Blocked by current limit'}
													</span>
													{suggested.has(group.groupId) ? (
														<Badge variant="composer">Suggested</Badge>
													) : null}
													{recommended.has(group.groupId) ? (
														<Badge variant="accent">Recommended</Badge>
													) : null}
												</div>
												<small className="text-xs text-faint-foreground">{group.warning}</small>
											</div>
											<input
												type="checkbox"
												name={`groups.${application.applicationId}`}
												value={group.groupId}
												data-recommended={recommended.has(group.groupId) ? 'true' : 'false'}
												checked={selected.has(group.groupId)}
												disabled={!group.offered}
												onChange={(event): void => {
													props.onToggleGroup(group.groupId, event.target.checked);
												}}
												className="mt-1 size-4 shrink-0 accent-primary"
											/>
										</label>
									))}
								{fieldError !== undefined ? (
									<p id={fieldErrorId} className="text-xs text-destructive">
										{fieldError.message}
									</p>
								) : null}
							</fieldset>
						);
					})}
				</div>
			</section>
		</Card>
	);
}

export function PermissionSelectionView(props: {
	readonly model: PermissionSelectionModel;
	readonly formAction: string;
	readonly csrfToken: string;
	readonly cancelAction?: string;
}): ReactElement {
	const [selections, setSelections] = useState<Readonly<Record<string, AppSelectionState>>>(() => {
		const initial: Record<string, AppSelectionState> = {};
		for (const app of props.model.applications) {
			initial[app.applicationId] = initialSelectionFor(app);
		}
		return initial;
	});

	const summaryText = permissionSelectionSummary(
		props.model.applications.map((app) =>
			countSelectedForSummary(app, selections[app.applicationId] ?? initialSelectionFor(app)),
		),
	);

	return (
		<div className="flex flex-col gap-5">
			<CeremonyHeader
				icon={<Link2Icon className="size-5" aria-hidden="true" />}
				title={`Choose Google access for ${props.model.agentId}`}
				description={
					<>
						Account owner: <strong className="text-foreground">{props.model.ownerLabel}</strong>
						{props.model.accountAlias === undefined ? '' : ` · ${props.model.accountAlias}`}
					</>
				}
			/>
			<p className="text-xs text-muted-foreground">
				These choices control Google consent. They do not change your per-call Deny, Ask or Allow
				policy.
			</p>

			{props.model.errors !== undefined && props.model.errors.length > 0 ? (
				<div id="permission-error-summary" role="alert" tabIndex={-1}>
					<Alert variant="destructive">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
						<div>
							<AlertTitle>Review these problems</AlertTitle>
							<AlertDescription>
								<ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
									{props.model.errors.map((error) => (
										<li key={`${error.applicationId}:${error.serviceId}`}>
											<a
												href={`#permission-error-${error.applicationId}-${error.serviceId}`}
												className="underline underline-offset-4"
											>
												{error.message}
											</a>
										</li>
									))}
								</ul>
							</AlertDescription>
						</div>
					</Alert>
				</div>
			) : null}

			<form
				action={props.formAction}
				data-permission-selector=""
				method="post"
				className="flex flex-col gap-4"
			>
				{props.model.applications.map((application) => {
					const selection =
						selections[application.applicationId] ?? initialSelectionFor(application);
					return (
						<PermissionApplicationSection
							key={application.applicationId}
							application={application}
							selection={selection}
							errors={props.model.errors ?? []}
							onModeChange={(mode): void => {
								setSelections((prev) => ({
									...prev,
									[application.applicationId]: {
										...selection,
										mode,
									},
								}));
							}}
							onToggleGroup={(groupId, checked): void => {
								const nextIds = checked
									? [...new Set([...selection.selectedGroupIds, groupId])]
									: selection.selectedGroupIds.filter((id) => id !== groupId);
								setSelections((prev) => ({
									...prev,
									[application.applicationId]: {
										mode: 'custom',
										selectedGroupIds: nextIds,
									},
								}));
							}}
						/>
					);
				})}

				<input name="csrfToken" type="hidden" value={props.csrfToken} />

				<div
					aria-live="polite"
					data-permission-summary=""
					className="rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-xs text-muted-foreground"
				>
					{summaryText}
				</div>

				<div className="flex flex-wrap gap-3">
					<div className="flex flex-1 flex-col">
						<Button type="submit" size="lg">
							Continue to Google
						</Button>
					</div>
					{props.cancelAction !== undefined ? (
						<Button
							type="submit"
							variant="secondary"
							size="lg"
							formAction={props.cancelAction}
							formMethod="post"
						>
							Cancel
						</Button>
					) : null}
				</div>
			</form>
		</div>
	);
}
