import { cn } from 'cn';
import { AlertCircleIcon, Building2Icon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Spinner } from '../ui/spinner';
import { BrandMark, CeremonyFrame, CeremonyHeader } from './ceremony-frame';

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
			<BrandMark />
			<CeremonyHeader
				icon={<Building2Icon className="size-5" />}
				title="Create your organization"
				description="Home for your workspaces, machines, and approvals."
			/>

			{props.errorMessage !== undefined && props.errorMessage !== null ? (
				<div className="mt-7">
					<Alert variant="destructive">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
						<div>
							<AlertTitle>Could not create organization</AlertTitle>
							<AlertDescription>{props.errorMessage}</AlertDescription>
						</div>
					</Alert>
				</div>
			) : null}

			<form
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
							inputSize={fieldSize}
							typography="mono"
							value={orgSlug}
							onChange={(event): void => {
								setSlugCustomized(true);
								setOrgSlug(
									event.target.value
										.toLowerCase()
										.replace(/[^a-z0-9-]+/g, '')
										.replace(/^-+/, ''),
								);
							}}
						/>
					</div>
				) : null}

				<div className={cn('flex flex-col', isPhone ? 'mt-auto pt-8' : 'pt-3')}>
					<Button
						type="submit"
						size={isPhone ? 'xl' : 'lg'}
						disabled={props.pending === true || cleanName.length === 0}
					>
						{props.pending === true ? <Spinner /> : null}
						<span>{props.pending === true ? 'Creating…' : 'Create organization'}</span>
					</Button>
				</div>
			</form>
		</CeremonyFrame>
	);
}
