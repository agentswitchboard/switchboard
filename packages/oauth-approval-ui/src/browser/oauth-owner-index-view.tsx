import { Button, Card, CeremonyHeader } from '@agent-collaboration/switchboard-ui';
import { Link2Icon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { OAuthOwnerIndexModel } from '../contracts.js';

export function OwnerIndexView(props: { readonly model: OAuthOwnerIndexModel }): ReactElement {
	const { model } = props;
	return (
		<div className="flex flex-col gap-5">
			<CeremonyHeader
				icon={<Link2Icon className="size-5" aria-hidden="true" />}
				title="Your agents and accounts"
				description="Connect your accounts. Choose what each agent can access."
			/>

			<Card padding="md">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex flex-col gap-0.5 text-xs">
						<span className="text-faint-foreground">Signed in as</span>
						<strong className="text-sm font-semibold text-foreground">{model.signedInEmail}</strong>
					</div>
					<form action="/oauth/auth/change-person" method="post">
						<input type="hidden" name="csrfToken" value={model.csrfToken} />
						<Button type="submit" variant="secondary" size="sm">
							Switch account
						</Button>
					</form>
				</div>
			</Card>

			<div className="flex flex-col gap-4">
				{model.agents.map((agent) => (
					<Card key={agent.agentId} padding="md">
						<section className="flex flex-col gap-3.5">
							<div className="flex items-center gap-3">
								<span
									aria-hidden="true"
									className="grid size-9 shrink-0 place-items-center rounded-md border border-border bg-elevated font-mono text-xs font-semibold text-foreground"
								>
									{agent.agentId.slice(0, 2).toUpperCase()}
								</span>
								<div className="flex flex-col">
									<h2 className="text-sm font-semibold text-foreground">{agent.agentId}</h2>
									<p className="text-xs text-muted-foreground">
										{agent.accounts.length === 0
											? 'No accounts connected'
											: `${String(agent.accounts.length)} ${agent.accounts.length === 1 ? 'connection' : 'connections'}`}
									</p>
								</div>
							</div>

							{agent.accounts.length > 0 ? (
								<ul className="flex flex-col gap-2">
									{agent.accounts.map((account) => (
										<li key={account.href}>
											<a
												href={account.href}
												className="flex items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 text-sm text-foreground transition-colors hover:border-border"
											>
												<span>{account.accountAlias}</span>
												<span className="text-xs font-medium text-primary-text">
													Manage access <span aria-hidden="true">↗</span>
												</span>
											</a>
										</li>
									))}
								</ul>
							) : null}

							{agent.applications.length === 0 ? (
								<p className="text-xs text-faint-foreground">
									No Google applications are enabled for this agent.
								</p>
							) : (
								<form
									action={`/oauth/agents/${encodeURIComponent(agent.agentId)}/connect`}
									method="post"
									className="flex flex-col gap-3"
								>
									<input type="hidden" name="csrfToken" value={model.csrfToken} />
									{agent.applications.length === 1 ? (
										<>
											<input
												type="hidden"
												name="applicationId"
												value={agent.applications[0]?.applicationId}
											/>
											<span className="text-xs text-muted-foreground">
												{agent.applications[0]?.label}
											</span>
										</>
									) : (
										<label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
											<span>Google application</span>
											<select
												name="applicationId"
												className="h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-foreground"
											>
												{agent.applications.map((application) => (
													<option key={application.applicationId} value={application.applicationId}>
														{application.label}
													</option>
												))}
											</select>
										</label>
									)}
									<div className="flex flex-col">
										<Button type="submit">Connect Google account</Button>
									</div>
								</form>
							)}
						</section>
					</Card>
				))}
			</div>

			<p className="text-xs text-faint-foreground">
				Connections are private to you. Access is authorized separately for each agent.
			</p>
		</div>
	);
}
