import type { GooglePolicyOverrideCell } from '@agent-collaboration/oauth-broker-contracts';
import {
	Alert,
	AlertDescription,
	Button,
	Card,
	CeremonyHeader,
	StatusBadge,
} from '@agent-collaboration/switchboard-ui';
import { ShieldCheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { OAuthAccountPolicyPage } from '../contracts.js';

function choiceLabel(cell: GooglePolicyOverrideCell, fallback: string): string {
	return cell.kind === 'inherit'
		? `Using default: ${fallback}`
		: `Your override: ${cell.disposition}`;
}

export function AccountPolicyView(props: { readonly model: OAuthAccountPolicyPage }): ReactElement {
	const { model } = props;
	const isPreview = model.after !== undefined;
	const editable = model.canEdit && model.state === 'active' && !isPreview;

	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-col gap-2">
				<a href="/oauth/agents" className="text-xs font-medium text-primary-text hover:underline">
					← Your agents and accounts
				</a>
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title={`${model.agentId} · ${model.accountAlias}`}
					description={`${model.applicationLabel} · Account owner: ${model.ownerLabel}`}
				/>
				<p className="text-xs text-muted-foreground">
					Google consent sets available access. These controls decide whether this agent must ask
					before using it. Setting Allow does not grant Google access.
				</p>
			</div>

			{model.state === 'applying' ? (
				<Alert role="status" variant="info">
					<AlertDescription>
						Your change is saved. Access remains paused while old runtime credentials are contained.
					</AlertDescription>
				</Alert>
			) : null}

			{!model.canEdit ? (
				<Alert variant="info">
					<AlertDescription>
						You can manage your connection, but are not configured to edit this agent’s account
						policy.
					</AlertDescription>
				</Alert>
			) : null}

			<form action={model.formAction} method="post" className="flex flex-col gap-4">
				{model.csrfToken !== undefined ? (
					<input type="hidden" name="csrfToken" value={model.csrfToken} />
				) : null}
				{!isPreview ? (
					<>
						<input type="hidden" name="expectedConfigRevision" value={model.configRevision} />
						<input
							type="hidden"
							name="expectedOverrideRevision"
							value={String(model.overrideRevision)}
						/>
					</>
				) : null}
				{Object.entries(model.services).map(([serviceId, cells]) => (
					<Card key={serviceId} padding="md">
						<fieldset className="flex flex-col gap-3">
							<legend className="font-mono text-xs font-semibold uppercase tracking-wider text-faint-foreground">
								{serviceId}
							</legend>
							{(['read', 'write'] as const).map((effect) => {
								const cell = cells[effect];
								const fallback =
									Object.entries(model.defaults).find(([id]) => id === serviceId)?.[1][effect] ??
									'deny';
								const maximumAllows =
									Object.entries(model.maximums)
										.find(([id]) => id === serviceId)?.[1]
										.includes(effect) ?? false;
								const effective =
									model.state !== 'active' || !maximumAllows
										? 'deny'
										: cell.kind === 'explicit'
											? cell.disposition
											: fallback;
								const selected = cell.kind === 'inherit' ? 'inherit' : cell.disposition;
								const proposedSelection =
									!maximumAllows && selected !== 'inherit' ? 'deny' : selected;
								const nextCell = Object.entries(model.after ?? {}).find(
									([id]) => id === serviceId,
								)?.[1][effect];
								return (
									<div
										key={effect}
										className="flex flex-col gap-2 rounded-md border border-border-subtle bg-input p-3.5"
									>
										<div className="flex items-center justify-between gap-2">
											<h3 className="text-sm font-semibold text-foreground">
												{effect === 'read' ? 'Read' : 'Write'}
											</h3>
											<StatusBadge
												tone={
													effective === 'allow'
														? 'positive'
														: effective === 'ask'
															? 'warning'
															: 'destructive'
												}
											>
												Effective: {effective}
											</StatusBadge>
										</div>
										<p className="text-xs text-muted-foreground">
											{choiceLabel(cell, fallback)} · Effective: {effective}
										</p>
										{!maximumAllows ? (
											<p className="text-xs text-warning">
												Blocked by current limit. Saved choices remain retained until you confirm a
												change.
											</p>
										) : null}
										{cell.kind === 'inherit' ? (
											<p className="text-xs text-faint-foreground">
												Operator changes to this default take effect automatically.
											</p>
										) : null}
										{nextCell !== undefined ? (
											<p className="text-xs text-primary-text">
												After confirmation: {choiceLabel(nextCell, fallback)}
											</p>
										) : null}
										{editable ? (
											<select
												aria-label={`${serviceId} ${effect}`}
												name={`${effect}.${serviceId}`}
												defaultValue={proposedSelection}
												className="h-9 w-full rounded-md border border-border bg-elevated px-3 text-sm text-foreground"
											>
												<option value="inherit">Use default ({fallback})</option>
												<option value="deny">Deny</option>
												<option value="ask" disabled={!maximumAllows}>
													Ask every time
												</option>
												<option value="allow" disabled={!maximumAllows}>
													Allow without asking
												</option>
											</select>
										) : null}
									</div>
								);
							})}
						</fieldset>
					</Card>
				))}
				{model.canEdit &&
				model.state === 'active' &&
				model.formAction !== undefined &&
				model.csrfToken !== undefined ? (
					<div className="flex flex-col">
						<Button type="submit" size="lg">
							{isPreview ? 'Confirm this account policy' : 'Preview changes'}
						</Button>
					</div>
				) : null}
			</form>

			<Card padding="md">
				<details className="flex flex-col gap-2">
					<summary className="cursor-pointer text-sm font-semibold text-foreground">
						Current command availability
					</summary>
					<ul className="mt-2 flex list-disc flex-col gap-1 pl-5 font-mono text-xs text-muted-foreground">
						{model.activities.map((activity) => (
							<li key={activity.operationId}>
								{activity.operationId}: {activity.availability.kind}
								{activity.availability.kind === 'ready'
									? ` (${activity.availability.disposition})`
									: ''}
							</li>
						))}
					</ul>
					<p className="mt-2 text-xs text-faint-foreground">
						These are current decisions, not approval for a future call.
					</p>
				</details>
			</Card>

			{model.connectionActions.length > 0 ? (
				<Card padding="md">
					<div className="flex flex-col gap-3">
						<h2 className="text-sm font-semibold text-foreground">Connection</h2>
						<div className="flex flex-wrap gap-2">
							{model.connectionActions.map((action) => (
								<form key={action.action} action={action.action} method="post">
									<input type="hidden" name="csrfToken" value={model.navigationCsrf} />
									<Button type="submit" variant="secondary" size="sm">
										{action.label}
									</Button>
								</form>
							))}
						</div>
					</div>
				</Card>
			) : null}

			{model.canEdit ? (
				<Card padding="md">
					<div className="flex flex-col gap-2">
						<h2 className="text-sm font-semibold text-foreground">Recent policy history</h2>
						<p className="text-xs text-faint-foreground">Showing up to 100 recent changes.</p>
						<ol className="flex flex-col gap-1 font-mono text-xs text-muted-foreground">
							{model.history.map((event) => (
								<li
									key={`${event.timestampMs}-${event.kind}-${event.oldRevision}-${event.newRevision}`}
								>
									{new Date(event.timestampMs).toISOString()} · {event.kind} · revision{' '}
									{event.oldRevision} → {event.newRevision}
								</li>
							))}
						</ol>
					</div>
				</Card>
			) : null}
		</div>
	);
}
