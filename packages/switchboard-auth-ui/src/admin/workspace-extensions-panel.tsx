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
import { type ReactElement } from 'react';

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

export interface WorkspaceExtensionsPanelProps {
	readonly bundle: WorkspaceExtensionBundleView;
	readonly ownedMachineIds: readonly string[];
	readonly syncingMachineKey?: string | null;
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
				aria-label="Extension sync status"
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
				<Table layout="fixed" aria-label="Extension sync status">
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
	syncingMachineKey = null,
	ownedMachineIds,
	onSyncMachine,
}: WorkspaceExtensionsPanelProps): ReactElement {
	return (
		<Card padding="md">
			<section
				aria-label="Workspace extensions"
				className="flex min-w-0 flex-col gap-3 text-sm wrap-anywhere"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="font-semibold text-foreground">Workspace extensions</h2>
				</div>
				<p className="text-xs text-muted-foreground">
					Read-only sync status for workspace extensions on allowed Macs. Inline browser editing is
					disabled; repo-backed plugin declarations are wired once Central updates the workspace
					extension contract.
				</p>
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-medium">{bundle.workspaceName}</span>
					<Badge>Version {bundle.revision}</Badge>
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
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-muted-foreground">No workspace extensions synced yet.</p>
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
