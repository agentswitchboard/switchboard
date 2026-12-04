import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { cn } from 'cn';
import { AlertCircleIcon, Building2Icon, PlusIcon, ShieldCheckIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode } from 'react';

import { SetupSteps, type SetupStepItem } from './setup-steps';

export function deriveOrganizationSlug(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

export interface CreateOrganizationViewProps {
	readonly initialName?: string;
	readonly isPhone?: boolean;
	readonly pending?: boolean;
	readonly errorMessage?: string | null;
	readonly showConfirmAgain?: boolean;
	readonly onConfirmAgain?: () => void;
	readonly setupSteps?: readonly SetupStepItem[];
	readonly footer?: ReactNode;
	readonly onSubmit: (input: { readonly name: string; readonly slug: string }) => void;
}

export function CreateOrganizationView(props: CreateOrganizationViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const fieldSize = isPhone ? 'lg' : 'default';
	const [orgName, setOrgName] = useState(props.initialName ?? '');
	const [orgSlug, setOrgSlug] = useState(deriveOrganizationSlug(props.initialName ?? ''));
	const [slugCustomized, setSlugCustomized] = useState(false);
	const [showSlugEdit, setShowSlugEdit] = useState(false);

	const cleanName = orgName.trim();
	const cleanSlug = orgSlug.trim() || deriveOrganizationSlug(cleanName);

	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="create-organization" className="flex flex-1 flex-col">
				<BrandMark />
				<CeremonyHeader
					icon={<Building2Icon className="size-5" aria-hidden="true" />}
					title="Create your organization"
					description="Home for your workspaces, machines, and approvals."
				/>

				{props.setupSteps !== undefined && props.setupSteps.length > 0 ? (
					<SetupSteps steps={props.setupSteps} />
				) : null}

				{props.errorMessage !== undefined && props.errorMessage !== null ? (
					<div className="mt-7">
						<Alert id="status" role="status" aria-live="polite" variant="destructive">
							<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
							<div>
								<AlertTitle>Could not create organization</AlertTitle>
								<AlertDescription>{props.errorMessage}</AlertDescription>
							</div>
						</Alert>
					</div>
				) : (
					<div id="status" role="status" aria-live="polite" className="sr-only" />
				)}

				<form
					id="create-organization"
					className="mt-9 flex flex-1 flex-col gap-5"
					onSubmit={(event): void => {
						event.preventDefault();
						if (cleanName.length === 0 || cleanSlug.length === 0) return;
						props.onSubmit({ name: cleanName, slug: cleanSlug });
					}}
				>
					<div className="flex flex-col gap-2">
						<label htmlFor="sb-org-name" className="text-xs font-medium text-muted-foreground">
							Organization name
						</label>
						<Input
							id="sb-org-name"
							name="organizationName"
							required
							value={orgName}
							placeholder="Acme Engineering"
							inputSize={fieldSize}
							onChange={(event): void => {
								const nextName = event.target.value;
								setOrgName(nextName);
								if (!slugCustomized) {
									setOrgSlug(deriveOrganizationSlug(nextName));
								}
							}}
						/>
						<div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-faint-foreground">
							<span className="min-w-0 truncate font-mono">
								switchboard.app/{cleanSlug || 'your-org'}
							</span>
							<button
								type="button"
								className="shrink-0 text-primary-text hover:underline"
								onClick={(): void => {
									setShowSlugEdit((prev) => !prev);
								}}
							>
								{showSlugEdit ? 'Done' : 'Edit handle'}
							</button>
						</div>
					</div>

					{showSlugEdit ? (
						<div className="flex flex-col gap-2">
							<label htmlFor="sb-org-slug" className="text-xs font-medium text-muted-foreground">
								URL handle
							</label>
							<Input
								id="sb-org-slug"
								name="organizationSlug"
								pattern="[a-z0-9\-]+"
								aria-describedby="sb-org-slug-hint"
								inputSize={fieldSize}
								typography="mono"
								value={orgSlug}
								onChange={(event): void => {
									const nextSlug = event.target.value
										.toLowerCase()
										.replace(/[^a-z0-9-]+/g, '')
										.replace(/^-+/, '');
									setSlugCustomized(nextSlug.length > 0);
									setOrgSlug(nextSlug);
								}}
							/>
							<p id="sb-org-slug-hint" className="text-xs text-faint-foreground">
								Used in links: lowercase letters, numbers, hyphens.
							</p>
						</div>
					) : (
						<input type="hidden" name="organizationSlug" value={cleanSlug} />
					)}

					<div className={cn('flex flex-col gap-2.5', isPhone ? 'mt-auto pt-8' : 'pt-3')}>
						<Button
							type="submit"
							size={isPhone ? 'xl' : 'lg'}
							disabled={props.pending === true || cleanName.length === 0}
						>
							{props.pending === true ? (
								<Spinner />
							) : (
								<PlusIcon className="size-4" aria-hidden="true" />
							)}
							<span>{props.pending === true ? 'Creating…' : 'Create organization'}</span>
						</Button>
						{props.showConfirmAgain === true && props.onConfirmAgain !== undefined ? (
							<Button
								id="confirm-second-factor-again"
								type="button"
								variant="secondary"
								size={isPhone ? 'xl' : 'lg'}
								onClick={props.onConfirmAgain}
							>
								<ShieldCheckIcon className="size-4" aria-hidden="true" />
								<span>Confirm again</span>
							</Button>
						) : null}
					</div>
				</form>

				{props.footer !== undefined ? <div className="mt-6">{props.footer}</div> : null}
			</div>
		</CeremonyFrame>
	);
}
