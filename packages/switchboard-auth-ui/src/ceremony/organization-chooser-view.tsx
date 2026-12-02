import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { AlertCircleIcon, Building2Icon, ChevronRightIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { SetupSteps, type SetupStepItem } from './setup-steps';

export interface OrganizationChoiceItem {
	readonly organizationId: string;
	readonly organizationName: string;
	readonly role: 'owner' | 'member';
}

export interface OrganizationChooserViewProps {
	readonly choices: readonly OrganizationChoiceItem[];
	readonly activeOrganizationId: string | null;
	readonly isPhone?: boolean;
	readonly embedded?: boolean;
	readonly pending?: boolean;
	readonly errorMessage?: string | null;
	readonly setupSteps?: readonly SetupStepItem[];
	readonly footer?: ReactNode;
	readonly onSelectOrganization: (organizationId: string) => void;
}

export function OrganizationChooserView(props: OrganizationChooserViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const embedded = props.embedded === true;

	const body = (
		<div
			data-sb-view={embedded ? undefined : 'organization-chooser'}
			data-organization-id={props.activeOrganizationId ?? undefined}
			className="flex flex-1 flex-col"
		>
			{!embedded ? (
				<>
					<BrandMark />
					<CeremonyHeader
						icon={<Building2Icon className="size-5" aria-hidden="true" />}
						title="Choose your organization"
						description="Select which organization you want to work in."
					/>
				</>
			) : null}

			{props.setupSteps !== undefined && props.setupSteps.length > 0 ? (
				<SetupSteps steps={props.setupSteps} />
			) : null}

			{props.errorMessage !== undefined && props.errorMessage !== null ? (
				<div className={embedded ? 'mb-4' : 'mt-7'}>
					<Alert id="status" role="status" aria-live="polite" variant="destructive">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
						<div>
							<AlertTitle>Could not switch organization</AlertTitle>
							<AlertDescription>{props.errorMessage}</AlertDescription>
						</div>
					</Alert>
				</div>
			) : (
				<div id="status" role="status" aria-live="polite" className="sr-only" />
			)}

			<form
				id="choose-organization"
				className={embedded ? 'flex flex-col' : 'mt-8 flex flex-col'}
				onSubmit={(event): void => {
					event.preventDefault();
					const submitter = (event.nativeEvent as SubmitEvent).submitter;
					if (submitter instanceof HTMLButtonElement && submitter.value.length > 0) {
						props.onSelectOrganization(submitter.value);
					}
				}}
			>
				<ul
					aria-label="Your organizations"
					className="flex flex-col divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-input"
				>
					{props.choices.map((choice) => {
						const isCurrent = choice.organizationId === props.activeOrganizationId;
						const canChoose = !isCurrent && props.pending !== true;
						const initial = choice.organizationName.trim().charAt(0).toUpperCase() || '?';
						return (
							<li key={choice.organizationId}>
								<button
									type="submit"
									name="organizationId"
									value={choice.organizationId}
									aria-label={
										isCurrent ? choice.organizationName : `Choose ${choice.organizationName}`
									}
									disabled={!canChoose}
									className="flex w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
								>
									<span
										aria-hidden="true"
										className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-elevated text-xs font-semibold text-foreground"
									>
										{initial}
									</span>
									<span className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="truncate text-sm font-medium text-foreground">
											{choice.organizationName}
										</span>
										<span className="flex items-center gap-1.5 text-xs text-faint-foreground">
											<span>{choice.role === 'owner' ? 'Owner' : 'Member'}</span>
											{isCurrent ? (
												<Badge variant="positive" dot>
													Current
												</Badge>
											) : null}
										</span>
									</span>
									{!isCurrent ? (
										<ChevronRightIcon
											className="size-4 shrink-0 text-faint-foreground"
											aria-hidden="true"
										/>
									) : null}
								</button>
							</li>
						);
					})}
				</ul>
			</form>

			{props.footer !== undefined ? <div className="mt-6">{props.footer}</div> : null}
		</div>
	);

	if (embedded) return body;
	return <CeremonyFrame isPhone={isPhone}>{body}</CeremonyFrame>;
}
