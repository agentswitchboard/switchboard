import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import {
	Table,
	TableHeader,
	TableHead,
	TableBody,
	TableRow,
	TableCell,
} from '@agent-collaboration/switchboard-ui/ui/table';
import type { ReactElement } from 'react';

import type {
	WorkspaceExtensionBundleView,
	WorkspaceExtensionProjection,
	WorkspaceExtensionProjectionState,
	WorkspaceExtensionSkill,
} from './workspace-harnesses-schema';

export interface WorkspaceExtensionsPanelProps {
	readonly bundle: WorkspaceExtensionBundleView;
	readonly canManageBundle: boolean;
	readonly ownedMachineIds: readonly string[];
	readonly onUpdateBundle?: ((workspaceId: string) => void) | undefined;
	readonly onSyncMachine?: ((machineId: string) => void) | undefined;
}

const projectionStatus = {
	unprojected: { label: 'Unprojected', variant: 'neutral' },
	syncing: { label: 'Syncing', variant: 'info' },
	projected: { label: 'Projected', variant: 'positive' },
	drifted: { label: 'Drifted', variant: 'warning' },
	failed: { label: 'Failed', variant: 'destructive' },
} as const satisfies Record<WorkspaceExtensionProjectionState, { label: string; variant: string }>;

function ShortDigest({ value }: { readonly value: string }): ReactElement {
	return (
		<code title={value} className="font-mono text-xs text-muted-foreground">
			{value.length > 16 ? `${value.slice(0, 16)}…` : value}
		</code>
	);
}

export function WorkspaceExtensionsPanel({
	bundle,
	canManageBundle,
	onUpdateBundle,
	ownedMachineIds,
	onSyncMachine,
}: WorkspaceExtensionsPanelProps): ReactElement {
	return (
		<Card padding="md">
			<section
				aria-label="Workspace skills bundle"
				className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="font-semibold text-foreground">Workspace skills bundle</h2>
					{canManageBundle && onUpdateBundle ? (
						<Button
							type="button"
							size="sm"
							variant="secondary"
							onClick={(): void => onUpdateBundle(bundle.workspaceId)}
						>
							Update skills bundle
						</Button>
					) : null}
				</div>
				<p className="text-xs text-muted-foreground">
					Non-executable skills only. Workspace MCP servers remain managed under Workspace MCP
					attachments.
				</p>
				{!canManageBundle ? (
					<p className="text-xs text-muted-foreground">
						Workspace Manager role with passkey step-up required to edit skills.
					</p>
				) : null}
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-medium">{bundle.workspaceName}</span>
					<Badge>Rev {bundle.revision}</Badge>
					{bundle.sha512Digest ? <ShortDigest value={bundle.sha512Digest} /> : null}
				</div>
				{bundle.skills.length ? (
					<ul className="divide-y divide-border-subtle">
						{bundle.skills.map((skill: WorkspaceExtensionSkill): ReactElement => (
							<li
								key={skill.name}
								className="flex flex-wrap items-center justify-between gap-2 py-2"
							>
								<div>
									<p className="font-medium">{skill.name}</p>
									{skill.description ? (
										<p className="text-xs text-muted-foreground">{skill.description}</p>
									) : null}
								</div>
								<ShortDigest value={skill.sha512} />
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">
						No skills attached to this workspace bundle yet.
					</p>
				)}
				<div className="overflow-x-auto">
					<div className="min-w-2xl">
						<Table layout="fixed" aria-label="Skills projections">
							<TableHeader>
								<TableRow>
									<TableHead density="compact" className="w-4/12">
										Machine
									</TableHead>
									<TableHead density="compact" className="w-4/12">
										Projection
									</TableHead>
									<TableHead density="compact" className="w-2/12">
										Revision
									</TableHead>
									<TableHead density="compact" className="w-2/12">
										Action
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{bundle.projections.map(
									(projection: WorkspaceExtensionProjection): ReactElement => {
										const { machineId, state, lastErrorCode } = projection;
										const { label, variant } = projectionStatus[state];
										const canSync =
											ownedMachineIds.includes(machineId) &&
											state !== 'syncing' &&
											onSyncMachine !== undefined;
										return (
											<TableRow key={machineId}>
												<TableCell density="compact">{projection.machineLabel}</TableCell>
												<TableCell density="compact">
													<Badge variant={variant} dot>
														{label}
													</Badge>
													{lastErrorCode ? (
														<code className="mt-1 block font-mono text-xs text-muted-foreground">
															{lastErrorCode}
														</code>
													) : null}
												</TableCell>
												<TableCell density="compact">{projection.revision}</TableCell>
												<TableCell density="compact">
													<Button
														type="button"
														size="xs"
														variant="secondary"
														disabled={!canSync}
														onClick={(): void => {
															if (canSync) onSyncMachine(machineId);
														}}
													>
														Sync to Mac
													</Button>
												</TableCell>
											</TableRow>
										);
									},
								)}
							</TableBody>
						</Table>
					</div>
				</div>
			</section>
		</Card>
	);
}
