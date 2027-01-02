import {
	Alert,
	AlertDescription,
	Button,
	buttonVariants,
	Card,
	CeremonyHeader,
	Input,
	Separator,
	StatusBadge,
} from '@agent-collaboration/switchboard-ui';
import {
	AlertCircleIcon,
	CheckCircle2Icon,
	Link2Icon,
	ShieldAlertIcon,
	ShieldCheckIcon,
} from 'lucide-react';
import { useState, type ReactElement } from 'react';

import type { OAuthApprovalPageModel, OAuthClientBootstrap } from '../contracts.js';
import { PermissionSelectionView } from './oauth-permission-selection-view.js';

export type ApprovalBootstrap = Extract<OAuthClientBootstrap, { readonly page: 'approval' }>;
type AccountConfirmationModel = Extract<
	OAuthApprovalPageModel,
	{ readonly kind: 'account-confirmation' }
>;
type DisconnectConfirmationModel = Extract<
	OAuthApprovalPageModel,
	{ readonly kind: 'disconnect-confirmation' }
>;

function AccountConfirmationView(props: {
	readonly model: AccountConfirmationModel;
	readonly formAction: string;
	readonly csrfToken: string;
	readonly cancelAction?: string;
}): ReactElement {
	const [alias, setAlias] = useState(props.model.accountLabel);
	const previousPermissionLabels = props.model.previousPermissionLabels;
	const previousPermissions = new Set(previousPermissionLabels ?? []);
	const grantedPermissions = new Set(props.model.grantedPermissionLabels);
	const addedPermissions = props.model.grantedPermissionLabels.filter(
		(label) => !previousPermissions.has(label),
	);
	const removedPermissions = (previousPermissionLabels ?? []).filter(
		(label) => !grantedPermissions.has(label),
	);

	return (
		<div className="flex flex-col gap-5">
			<CeremonyHeader
				icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
				title={props.model.accountLabel}
				description={`Google returned this account for ${props.model.applicationLabel}.`}
			/>

			<Card padding="md">
				{previousPermissionLabels === undefined ? (
					<div className="flex flex-col gap-2">
						<h2 className="text-sm font-semibold text-foreground">Granted access</h2>
						<ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
							{props.model.grantedPermissionLabels.map((label, labelIndex) => (
								<li key={`${String(labelIndex)}:${label}`}>{label}</li>
							))}
						</ul>
					</div>
				) : (
					<div className="flex flex-col gap-3">
						<h2 className="text-sm font-semibold text-foreground">Permission changes</h2>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<div className="flex flex-col gap-1">
								<h3 className="text-xs font-semibold text-muted-foreground">Before</h3>
								<ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">
									{previousPermissionLabels.length === 0 ? (
										<li>No access</li>
									) : (
										previousPermissionLabels.map((label, labelIndex) => (
											<li key={`before:${String(labelIndex)}:${label}`}>{label}</li>
										))
									)}
								</ul>
							</div>
							<div className="flex flex-col gap-1">
								<h3 className="text-xs font-semibold text-muted-foreground">After</h3>
								<ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-foreground">
									{props.model.grantedPermissionLabels.length === 0 ? (
										<li>No access</li>
									) : (
										props.model.grantedPermissionLabels.map((label, labelIndex) => (
											<li key={`after:${String(labelIndex)}:${label}`}>{label}</li>
										))
									)}
								</ul>
							</div>
						</div>
						<Separator />
						<div className="flex flex-col gap-1.5 text-xs">
							<div>
								<h3 className="font-semibold text-positive">Added</h3>
								<p className="text-muted-foreground">{addedPermissions.join(', ') || 'None'}</p>
							</div>
							<div>
								<h3 className="font-semibold text-destructive">Removed</h3>
								<p className="text-muted-foreground">{removedPermissions.join(', ') || 'None'}</p>
							</div>
						</div>
					</div>
				)}
			</Card>

			<form action={props.formAction} method="post" className="flex flex-col gap-4">
				<input name="csrfToken" type="hidden" value={props.csrfToken} />
				<div className="flex flex-col gap-1.5">
					<label htmlFor="accountAlias" className="text-xs font-medium text-muted-foreground">
						Name this account for the agent
					</label>
					<Input
						id="accountAlias"
						name="accountAlias"
						type="text"
						required
						maxLength={320}
						value={alias}
						onChange={(event): void => {
							setAlias(event.target.value);
						}}
					/>
				</div>
				<div className="flex flex-wrap gap-3">
					<div className="flex flex-1 flex-col">
						<Button type="submit" size="lg">
							Confirm this account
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

function DisconnectConfirmationView(props: {
	readonly model: DisconnectConfirmationModel;
	readonly formAction: string;
	readonly csrfToken: string;
	readonly cancelAction?: string;
}): ReactElement {
	return (
		<div className="flex flex-col gap-5">
			<CeremonyHeader
				icon={<ShieldAlertIcon className="size-5" aria-hidden="true" />}
				title={`Disconnect ${props.model.accountAlias} from ${props.model.agentId}?`}
				description={`${props.model.applicationLabel}: this stops local access for this agent. Other agents stay connected. Google consent is not revoked.`}
			/>
			<form action={props.formAction} method="post" className="flex flex-wrap gap-3">
				<input name="csrfToken" type="hidden" value={props.csrfToken} />
				<div className="flex flex-1 flex-col">
					<Button type="submit" variant="destructive" size="lg">
						Disconnect this authorization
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
			</form>
		</div>
	);
}

export function ApprovalBootstrapView(props: {
	readonly bootstrap: ApprovalBootstrap;
}): ReactElement {
	const { bootstrap } = props;
	const { model } = bootstrap;

	if (model.kind === 'permission-selection') {
		return (
			<PermissionSelectionView
				model={model}
				formAction={bootstrap.formAction ?? ''}
				csrfToken={bootstrap.csrfToken ?? ''}
				{...(bootstrap.cancelAction === undefined ? {} : { cancelAction: bootstrap.cancelAction })}
			/>
		);
	}
	if (model.kind === 'account-confirmation') {
		return (
			<AccountConfirmationView
				model={model}
				formAction={bootstrap.formAction ?? ''}
				csrfToken={bootstrap.csrfToken ?? ''}
				{...(bootstrap.cancelAction === undefined ? {} : { cancelAction: bootstrap.cancelAction })}
			/>
		);
	}
	if (model.kind === 'disconnect-confirmation') {
		return (
			<DisconnectConfirmationView
				model={model}
				formAction={bootstrap.formAction ?? ''}
				csrfToken={bootstrap.csrfToken ?? ''}
				{...(bootstrap.cancelAction === undefined ? {} : { cancelAction: bootstrap.cancelAction })}
			/>
		);
	}
	if (model.kind === 'application-progress') {
		return (
			<div className="flex flex-col gap-5">
				<CeremonyHeader
					icon={<Link2Icon className="size-5" aria-hidden="true" />}
					title="Connecting Google applications"
					description="Continue to Google to finish authorizing each application."
				/>
				<Card padding="md">
					<ol className="flex flex-col gap-2">
						{model.applications.map((application) => (
							<li
								key={application.applicationId}
								className="flex items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-sm"
							>
								<span className="font-medium text-foreground">{application.label}</span>
								<StatusBadge
									tone={
										application.status === 'completed'
											? 'positive'
											: application.status === 'failed'
												? 'destructive'
												: 'warning'
									}
								>
									{application.status}
								</StatusBadge>
							</li>
						))}
					</ol>
				</Card>
				<div className="flex flex-col gap-2.5">
					<a href={bootstrap.continueUrl ?? '#'} className={buttonVariants({ size: 'lg' })}>
						Continue to Google
					</a>
					{bootstrap.cancelAction !== undefined && bootstrap.csrfToken !== undefined ? (
						<form action={bootstrap.cancelAction} method="post" className="flex flex-col">
							<input name="csrfToken" type="hidden" value={bootstrap.csrfToken} />
							<Button type="submit" variant="secondary" size="lg">
								Cancel remaining applications
							</Button>
						</form>
					) : null}
				</div>
			</div>
		);
	}
	if (model.kind === 'partial-completion') {
		return (
			<div className="flex flex-col gap-5">
				<CeremonyHeader
					icon={<AlertCircleIcon className="size-5" aria-hidden="true" />}
					title="Some applications need attention"
					description="Retry the remaining applications or cancel."
				/>
				<Card padding="md">
					<div className="flex flex-col gap-3">
						<div>
							<h2 className="text-sm font-semibold text-foreground">Connected</h2>
							<ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
								{model.completed.map((label, index) => (
									<li key={`${String(index)}:${label}`}>{label}</li>
								))}
							</ul>
						</div>
						<Separator />
						<div>
							<h2 className="text-sm font-semibold text-foreground">Retryable</h2>
							<ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
								{model.retryable.map((label, index) => (
									<li key={`${String(index)}:${label}`}>{label}</li>
								))}
							</ul>
						</div>
					</div>
				</Card>
				<form action={bootstrap.formAction} method="post" className="flex flex-wrap gap-3">
					<input name="csrfToken" type="hidden" value={bootstrap.csrfToken} />
					<div className="flex flex-1 flex-col">
						<Button type="submit" size="lg">
							Retry Google authorization
						</Button>
					</div>
					{bootstrap.cancelAction !== undefined ? (
						<Button
							type="submit"
							variant="secondary"
							size="lg"
							formAction={bootstrap.cancelAction}
							formMethod="post"
						>
							Cancel remaining applications
						</Button>
					) : null}
				</form>
			</div>
		);
	}
	if (model.kind === 'completed') {
		return (
			<div className="flex flex-col gap-4">
				<CeremonyHeader
					icon={<CheckCircle2Icon className="size-5" aria-hidden="true" />}
					title={`${model.accountLabel} is connected`}
					description="You can return to your application."
				/>
			</div>
		);
	}
	const heading =
		model.kind === 'expired'
			? 'Authorization expired'
			: model.kind === 'cancelled'
				? 'Authorization cancelled'
				: model.kind === 'disconnected'
					? 'Account authorization disconnected'
					: model.kind === 'pending'
						? 'Change saved; access is paused'
						: 'Authorization failed';
	return (
		<div className="flex flex-col gap-4">
			<CeremonyHeader
				icon={<AlertCircleIcon className="size-5" aria-hidden="true" />}
				title={heading}
				description={model.kind}
			/>
			<Alert role="alert" variant={model.kind === 'pending' ? 'info' : 'destructive'}>
				<AlertDescription>{model.message}</AlertDescription>
			</Alert>
		</div>
	);
}
