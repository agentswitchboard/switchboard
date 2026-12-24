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
import { useRef, useState, type ReactElement } from 'react';

import {
	describeHarnessErrorCode,
	skillCopyStatus,
	unknownSkillCopyError,
} from '../machines/machine-harnesses-schema';
import { HARNESS_DISPLAY_LABELS, type AccountHarnessKind } from '../shared/harness-labels';
import type {
	WorkspaceExtensionBundleView,
	WorkspaceExtensionProjection,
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
	readonly saveError?: string | null | undefined;
	readonly onDismissSaveError?: (() => void) | undefined;
	readonly syncingMachineKey?: string | null;
	readonly onSaveBundle?: (input: SaveWorkspaceBundleInput) => void;
	readonly onSyncMachine?:
		| ((machineId: string, harness: AccountHarnessKind | null) => void)
		| undefined;
}

function ShortDigest({ value }: { readonly value: string }): ReactElement {
	return (
		<code title={value} className="font-mono text-xs text-muted-foreground">
			{value.length > 16 ? `${value.slice(0, 16)}…` : value}
		</code>
	);
}

function skillDraftError(skills: readonly EditableSkill[]): string | null {
	const names = new Set<string>();
	for (const { name, relativeFiles } of skills) {
		if (!/^[a-z0-9_-][a-z0-9_.-]{0,63}$/u.test(name) || name.endsWith('.') || name.includes('..'))
			return 'Skill names must use 1–64 lowercase letters, numbers, underscores, hyphens or single interior dots.';
		if (names.has(name)) return 'Each skill needs a unique name.';
		names.add(name);
		if (!relativeFiles.find((file) => file.required)?.content.trim())
			return 'Enter the SKILL.md content for each skill.';
		const paths = new Set<string>();
		for (const { path, content } of relativeFiles) {
			if (
				path.length > 512 ||
				path
					.split('/')
					.some((part) => part.endsWith('.') || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u.test(part))
			)
				return 'Use a safe relative file path of up to 512 characters.';
			if (!content.isWellFormed() || content.includes('\0'))
				return 'Skill files must contain valid text without a null character.';
			const lower = path.toLowerCase();
			if (paths.has(lower)) return 'Each file needs a unique path, ignoring case.';
			paths.add(lower);
		}
	}
	return null;
}

interface EditableSkill {
	readonly rowId: string;
	readonly name: string;
	readonly relativeFiles: readonly {
		readonly rowId: string;
		readonly required: boolean;
		readonly path: string;
		readonly content: string;
	}[];
}
function editableSkill(skill: WorkspaceSkillDraft, rowId: string): EditableSkill {
	return {
		rowId,
		name: skill.name,
		relativeFiles: skill.relativeFiles.map((file) => ({
			...file,
			rowId: file.path,
			required: file.path === 'SKILL.md',
		})),
	};
}
function SkillsEditor({
	initial,
	save,
	saving,
	saveError,
	dismissSaveError,
	cancel,
}: {
	readonly initial: readonly WorkspaceSkillDraft[];
	readonly save: (skills: readonly WorkspaceSkillDraft[]) => void;
	readonly saving: boolean;
	readonly saveError: string | null;
	readonly dismissSaveError: (() => void) | undefined;
	readonly cancel: () => void;
}): ReactElement {
	// Names and paths can change during editing. Keep focus on the original row.
	const nextRow = useRef(0);
	const [skills, setSkills] = useState(() =>
		initial.map((skill) => editableSkill(skill, skill.name)),
	);
	function updateDraft(nextSkills: EditableSkill[]): void {
		dismissSaveError?.();
		setSkills(nextSkills);
	}
	function updateFiles(skill: EditableSkill, relativeFiles: EditableSkill['relativeFiles']): void {
		updateDraft(skills.map((entry) => (entry === skill ? { ...entry, relativeFiles } : entry)));
	}
	const [attempted, setAttempted] = useState(false);
	const error = skillDraftError(skills);
	const alertMessage = attempted && error ? error : saveError;
	return (
		<form
			noValidate
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				setAttempted(true);
				if (!error && !saving)
					save(
						skills.map(({ name, relativeFiles }) => ({
							name,
							relativeFiles: relativeFiles.map(({ path, content }) => ({ path, content })),
						})),
					);
			}}
		>
			{skills.map((skill) => (
				<fieldset
					key={skill.rowId}
					disabled={saving}
					className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3"
				>
					<label>
						Skill name
						<Input
							required
							maxLength={64}
							value={skill.name}
							onChange={(event) =>
								updateDraft(
									skills.map((entry) =>
										entry === skill ? { ...skill, name: event.currentTarget.value } : entry,
									),
								)
							}
						/>
					</label>
					{skill.relativeFiles.map((file, fileIndex) => (
						<div key={file.rowId} className="flex min-w-0 flex-col gap-2">
							{!file.required ? (
								<div className="flex flex-wrap items-end gap-2">
									<label className="min-w-0 flex-1">
										File path
										<Input
											typography="mono"
											required
											value={file.path}
											onChange={(event) =>
												updateFiles(
													skill,
													skill.relativeFiles.with(fileIndex, {
														...file,
														path: event.currentTarget.value,
													}),
												)
											}
										/>
									</label>
									<Button
										type="button"
										size="xs"
										variant="ghost"
										onClick={() =>
											updateFiles(
												skill,
												skill.relativeFiles.filter((entry) => entry !== file),
											)
										}
									>
										Remove file
									</Button>
								</div>
							) : null}
							<label>
								{file.required ? 'SKILL.md' : 'File content'}
								<span className={file.required ? 'block' : 'block font-mono'}>
									<Textarea
										rows={5}
										required={file.required}
										value={file.content}
										onChange={(event) =>
											updateFiles(
												skill,
												skill.relativeFiles.with(fileIndex, {
													...file,
													content: event.currentTarget.value,
												}),
											)
										}
									/>
								</span>
							</label>
						</div>
					))}
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							variant="secondary"
							onClick={() =>
								updateFiles(skill, [
									...skill.relativeFiles,
									{ rowId: `new:${nextRow.current++}`, required: false, path: '', content: '' },
								])
							}
						>
							Add file
						</Button>
						<Button
							type="button"
							size="sm"
							variant="destructive-outline"
							onClick={() => updateDraft(skills.filter((entry) => entry !== skill))}
						>
							Remove skill
						</Button>
					</div>
				</fieldset>
			))}
			{alertMessage ? <Alert variant="destructive">{alertMessage}</Alert> : null}
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={saving}
					onClick={() =>
						updateDraft([
							...skills,
							editableSkill(
								{ name: '', relativeFiles: [{ path: 'SKILL.md', content: '' }] },
								`new:${nextRow.current++}`,
							),
						])
					}
				>
					Add skill
				</Button>
				<Button type="submit" size="sm" disabled={saving}>
					Save skills bundle
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={saving}
					onClick={() => {
						dismissSaveError?.();
						cancel();
					}}
				>
					Cancel
				</Button>
			</div>
		</form>
	);
}
type ProjectionProps = Pick<
	WorkspaceExtensionsPanelProps,
	'ownedMachineIds' | 'onSyncMachine' | 'syncingMachineKey'
> & { readonly projections: readonly WorkspaceExtensionProjection[] };

function SkillsProjections({
	projections,
	ownedMachineIds,
	onSyncMachine,
	syncingMachineKey,
}: ProjectionProps): ReactElement {
	const rows = projections.map(
		({
			machineId,
			machineLabel,
			harness,
			state,
			revision,
			lastErrorCode,
		}: WorkspaceExtensionProjection) => {
			const { label, variant } = skillCopyStatus[state];
			const key = machineId + ':' + (harness ?? 'all');
			const canSync =
				!syncingMachineKey &&
				ownedMachineIds.includes(machineId) &&
				state !== 'syncing' &&
				onSyncMachine !== undefined;
			return {
				key,
				revision,
				machine: (
					<>
						<span className="min-w-0 wrap-anywhere">{machineLabel}</span>
						{harness ? <Badge>{HARNESS_DISPLAY_LABELS[harness]}</Badge> : null}
					</>
				),
				status: (
					<>
						<Badge variant={variant} dot>
							{label}
						</Badge>
						{lastErrorCode ? (
							<>
								<p className="text-xs">
									{describeHarnessErrorCode(lastErrorCode) ?? unknownSkillCopyError}
								</p>
								<details className="text-xs text-muted-foreground">
									<summary className="cursor-pointer py-1">Technical details</summary>
									<div className="flex flex-col gap-2 py-2 tabular-nums">
										<code className="min-w-0 font-mono break-all">{lastErrorCode}</code>
									</div>
								</details>
							</>
						) : null}
					</>
				),
				action: (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						disabled={!canSync}
						onClick={(): void => {
							if (canSync) onSyncMachine(machineId, harness ?? null);
						}}
					>
						{syncingMachineKey === key ? 'Syncing…' : 'Sync to Mac'}
					</Button>
				),
			};
		},
	);
	return (
		<>
			<ul
				aria-label="Skill copies"
				data-extensions-projections-phone=""
				className="flex min-w-0 flex-col gap-2 sm:hidden"
			>
				{rows.map((row) => (
					<li
						key={row.key}
						className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-subtle bg-input/50 p-3"
					>
						<div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
							{row.machine}
							<Badge>Version {row.revision}</Badge>
						</div>
						<div className="flex min-w-0 flex-wrap items-center gap-2">
							<span className="text-xs text-muted-foreground">Status</span>
							{row.status}
						</div>
						<div>{row.action}</div>
					</li>
				))}
			</ul>
			<div className="hidden sm:block">
				<Table layout="fixed" aria-label="Skill copies">
					<TableHeader>
						<TableRow>
							<TableHead density="compact" className="w-3/12">
								Machine
							</TableHead>
							<TableHead density="compact" className="w-4/12">
								Status
							</TableHead>
							<TableHead density="compact" className="w-2/12">
								Version
							</TableHead>
							<TableHead density="compact" className="w-3/12">
								Action
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((row) => (
							<TableRow key={row.key}>
								<TableCell density="compact">
									<div className="flex flex-wrap items-center gap-1">{row.machine}</div>
								</TableCell>
								<TableCell density="compact">
									<div className="flex min-w-0 flex-col gap-1">{row.status}</div>
								</TableCell>
								<TableCell density="compact">{row.revision}</TableCell>
								<TableCell density="compact">{row.action}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</div>
		</>
	);
}

export function WorkspaceExtensionsPanel({
	bundle,
	canManageBundle,
	onUpdateBundle,
	onSaveBundle,
	savingBundle = false,
	saveError,
	onDismissSaveError,
	syncingMachineKey = null,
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
					Syncs workspace skills (including executable helper scripts) to your Macs. Workspace MCP
					servers remain managed under Workspace MCP attachments.
				</p>
				{!canManageBundle ? (
					<p className="text-xs text-muted-foreground">
						Workspace Manager role with passkey step-up required to edit skills.
					</p>
				) : null}
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-medium">{bundle.workspaceName}</span>
					<Badge>Version {bundle.revision}</Badge>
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
						saveError={saveError ?? null}
						dismissSaveError={onDismissSaveError}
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
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">
						No skills attached to this workspace bundle yet.
					</p>
				)}
				<SkillsProjections
					projections={bundle.projections}
					ownedMachineIds={ownedMachineIds}
					syncingMachineKey={syncingMachineKey}
					onSyncMachine={onSyncMachine}
				/>
			</section>
		</Card>
	);
}
