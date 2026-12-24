import { Alert } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import {
	Table,
	TableHeader,
	TableHead,
	TableBody,
	TableRow,
	TableCell,
} from '@agent-collaboration/switchboard-ui/ui/table';
import { Textarea } from '@agent-collaboration/switchboard-ui/ui/textarea';
import { useState, type ReactElement } from 'react';

import { HARNESS_DISPLAY_LABELS, type AccountHarnessKind } from '../shared/harness-labels';
import type {
	WorkspaceExtensionBundleView,
	WorkspaceExtensionProjection,
	WorkspaceExtensionProjectionState,
	WorkspaceExtensionSkill,
} from './workspace-harnesses-schema';

export interface WorkspaceSkillDraft {
	readonly name: string;
	readonly relativeFiles: readonly { readonly path: string; readonly content: string }[];
}
export interface SaveWorkspaceBundleInput {
	readonly workspaceId: string;
	readonly expectedRevision: number | null;
	readonly skills: readonly WorkspaceSkillDraft[];
}
export interface WorkspaceExtensionsPanelProps {
	readonly bundle: WorkspaceExtensionBundleView;
	readonly canManageBundle: boolean;
	readonly ownedMachineIds: readonly string[];
	readonly onUpdateBundle?: ((workspaceId: string) => void) | undefined;
	readonly editableSkills?: readonly WorkspaceSkillDraft[];
	readonly savingBundle?: boolean;
	readonly syncingMachineKey?: string | null;
	readonly onSaveBundle?: (input: SaveWorkspaceBundleInput) => void;
	readonly onSyncMachine?:
		| ((machineId: string, harness: AccountHarnessKind | null) => void)
		| undefined;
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

function SkillsEditor({
	initial,
	save,
	saving,
	cancel,
}: {
	readonly initial: readonly WorkspaceSkillDraft[];
	readonly save: (skills: readonly WorkspaceSkillDraft[]) => void;
	readonly saving: boolean;
	readonly cancel: () => void;
}): ReactElement {
	const [skills, setSkills] = useState(initial);
	const unique = new Set(skills.map((skill) => skill.name)).size === skills.length;
	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (unique && !saving) save(skills);
			}}
		>
			{skills.map((skill, index) => (
				<fieldset
					key={index}
					disabled={saving}
					className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3"
				>
					<label>
						Skill name
						<Input
							required
							maxLength={64}
							pattern="[a-z0-9_.\-]+"
							value={skill.name}
							onChange={(event) =>
								setSkills(
									skills.map((entry) =>
										entry === skill ? { ...skill, name: event.currentTarget.value } : entry,
									),
								)
							}
						/>
					</label>
					<label>
						SKILL.md
						<Textarea
							required
							value={skill.relativeFiles.find((file) => file.path === 'SKILL.md')?.content ?? ''}
							onChange={(event) =>
								setSkills(
									skills.map((entry) =>
										entry === skill
											? {
													...skill,
													relativeFiles: skill.relativeFiles.map((file) =>
														file.path === 'SKILL.md'
															? { ...file, content: event.currentTarget.value }
															: file,
													),
												}
											: entry,
									),
								)
							}
						/>
					</label>
					<Button
						type="button"
						size="sm"
						variant="secondary"
						onClick={() => setSkills(skills.filter((entry) => entry !== skill))}
					>
						Remove skill
					</Button>
				</fieldset>
			))}
			{unique ? null : <Alert variant="warning">Each skill needs a unique name.</Alert>}
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={saving}
					onClick={() =>
						setSkills([...skills, { name: '', relativeFiles: [{ path: 'SKILL.md', content: '' }] }])
					}
				>
					Add skill
				</Button>
				<Button type="submit" size="sm" disabled={saving || !unique}>
					Save skills bundle
				</Button>
				<Button type="button" size="sm" variant="ghost" disabled={saving} onClick={cancel}>
					Cancel
				</Button>
			</div>
		</form>
	);
}
export function WorkspaceExtensionsPanel({
	bundle,
	canManageBundle,
	onUpdateBundle,
	onSaveBundle,
	savingBundle = false,
	syncingMachineKey,
	editableSkills,
	ownedMachineIds,
	onSyncMachine,
}: WorkspaceExtensionsPanelProps): ReactElement {
	const [editingKey, setEditingKey] = useState<string | null>(null);
	const key = JSON.stringify([bundle.workspaceId, bundle.revision]);
	const editing = editingKey === key && canManageBundle && onSaveBundle;
	const canEdit = onSaveBundle && (editableSkills !== undefined || bundle.skills.length === 0);

	return (
		<Card padding="md">
			<section
				aria-label="Workspace skills bundle"
				className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="font-semibold text-foreground">Workspace skills bundle</h2>
					{canManageBundle && !editing && (canEdit || onUpdateBundle) ? (
						<Button
							type="button"
							size="sm"
							variant="secondary"
							disabled={savingBundle}
							onClick={(): void =>
								canEdit ? setEditingKey(key) : onUpdateBundle?.(bundle.workspaceId)
							}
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
				{editing ? (
					<SkillsEditor
						key={key}
						initial={editableSkills ?? []}
						save={(skills) =>
							onSaveBundle({
								workspaceId: bundle.workspaceId,
								expectedRevision: bundle.sha512Digest === null ? null : bundle.revision,
								skills,
							})
						}
						saving={savingBundle}
						cancel={() => setEditingKey(null)}
					/>
				) : bundle.skills.length ? (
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
										const projectionKey = machineId + ':' + (projection.harness ?? 'all');
										const canSync =
											!syncingMachineKey &&
											ownedMachineIds.includes(machineId) &&
											state !== 'syncing' &&
											onSyncMachine !== undefined;
										return (
											<TableRow key={projectionKey}>
												<TableCell density="compact">
													{projection.machineLabel}{' '}
													{projection.harness ? (
														<Badge>{HARNESS_DISPLAY_LABELS[projection.harness]}</Badge>
													) : null}
												</TableCell>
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
															if (canSync) onSyncMachine(machineId, projection.harness ?? null);
														}}
													>
														{syncingMachineKey === projectionKey ? 'Syncing…' : 'Sync to Mac'}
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
