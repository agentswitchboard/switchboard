import type {
	WorkspacesPanelProps,
	WorkspaceMembershipStatus,
	WorkspaceExtensionsPanelProps,
	SaveWorkspaceBundleInput,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import type {
	OrganizationMachineSummary,
	AccountHarnessKind,
} from '@agent-collaboration/switchboard-auth-ui/machines';
import { useQuery } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';

import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { createPageClock, useMountedRef } from './island-subscriptions';
import type { OrganizationAdminLink, ConfirmSecondFactor } from './organization-admin-calls';
import { centralQueryKey, createSignedInQueryClient } from './person-link-query-factories';
import { usePersonLinkStore } from './person-link-store';
import {
	loadWorkspaceHarnessUsage,
	loadWorkspaceExtensions,
	upsertWorkspaceExtensionsBundleWithStepUp,
	triggerWorkspaceExtensionsSyncWithStepUp,
} from './workspace-harnesses-calls';

interface WorkspaceHarnessInput {
	readonly link: OrganizationAdminLink;
	readonly nextId: () => string;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly organizationId: OrganizationId;
	readonly visibleWorkspaces: readonly OrganizationWorkspace[];
	readonly machines: readonly OrganizationMachineSummary[];
	readonly membershipStatus: Readonly<Record<string, WorkspaceMembershipStatus>> | undefined;
	readonly machinesHref?: string | undefined;
	readonly onOpenMachines?: (() => void) | undefined;
	readonly onStatus: (message: string, tone: 'info' | 'destructive') => void;
}
type WorkspaceHarnessProps = Pick<
	WorkspacesPanelProps,
	| 'selectedWorkspaceId'
	| 'setSelectedWorkspaceId'
	| 'harnessUsageSummary'
	| 'extensionsBundle'
	| 'extensionsUnavailableMessage'
	| 'extensionsLoading'
>;
export function useWorkspaceHarnesses(input: WorkspaceHarnessInput): WorkspaceHarnessProps {
	const {
		link,
		nextId,
		organizationId,
		visibleWorkspaces,
		machines,
		confirmSecondFactor,
		onStatus,
	} = input;
	const store = usePersonLinkStore();
	const mounted = useMountedRef();
	const [clock] = useState(() => createPageClock(Date.now, 60_000));
	const nowMs = useSyncExternalStore(clock.subscribe, clock.getSnapshot, clock.getSnapshot);
	const [client] = useState(() => store?.queryClient ?? createSignedInQueryClient());
	const generation = store?.getSnapshot().sessionGeneration ?? 0;
	const [selected, setSelectedWorkspaceId] = useState<string>();
	const [busy, setBusy] = useState<{ workspaceId: string; key: string } | null>(null);
	const [saveError, setSaveError] = useState<{ workspaceId: string; message: string } | null>(null);
	const active = visibleWorkspaces.filter((ws) => ws.state === 'active');
	const workspace = active.find((ws) => ws.workspaceId === selected) ?? active[0];
	const workspaceId = workspace?.workspaceId ?? '';
	if (selected && selected !== workspace?.workspaceId) setSelectedWorkspaceId(undefined);
	const readLink = store?.checked ?? link;
	const machineLabelsById = new Map(machines.map((machine) => [machine.machineId, machine.label]));
	const options = { enabled: !!workspace, staleTime: 15_000, retry: false } as const;
	const usage = useQuery(
		{
			...options,
			queryKey: centralQueryKey(generation, organizationId, 'readWorkspaceHarnessUsage', {
				workspaceId,
				shape: 'all',
			}),
			queryFn: async ({ signal }) => {
				const result = await loadWorkspaceHarnessUsage({
					link: readLink,
					nextId,
					workspaceId,
					shouldContinue: () => !signal.aborted,
				});
				if (result.kind === 'unavailable') throw new Error(result.message);
				return result;
			},
		},
		client,
	);
	const extensions = useQuery(
		{
			...options,
			queryKey: centralQueryKey(generation, organizationId, 'workspaceExtensions', { workspaceId }),
			queryFn: async ({ signal }) => {
				const result = await loadWorkspaceExtensions({
					link: readLink,
					workspaceId,
					workspaceName: workspace?.name ?? '',
					machineLabelsById,
					shouldContinue: () => !signal.aborted,
				});
				if (result.kind === 'unavailable') throw new Error(result.message);
				return result;
			},
		},
		client,
	);
	if (!workspace) return {};
	const membership = input.membershipStatus?.[workspaceId];
	const canManageBundle = membership?.kind === 'joined' && membership.role === 'workspace_manager';
	const ownedMachineIds = machines
		.filter((machine) => machine.state === 'active')
		.map((machine) => machine.machineId);
	const current = (): boolean => mounted.current && (!store || store.isActive());
	const writer = { link, nextId, confirmSecondFactor, workspaceId, shouldContinue: current };
	async function write(
		key: string,
		operation: () => ReturnType<typeof upsertWorkspaceExtensionsBundleWithStepUp>,
	): Promise<void> {
		if (busy || !current()) return;
		setBusy({ workspaceId, key });
		if (key === 'save') setSaveError(null);
		try {
			const result = await operation();
			if (!current()) return;
			if (result.kind === 'failed') {
				if (key === 'save') setSaveError({ workspaceId, message: result.message });
				onStatus(result.message, 'destructive');
				return;
			}
			onStatus(key === 'save' ? 'Workspace skills updated.' : 'Skills sync requested.', 'info');
			await client.refetchQueries({
				queryKey: centralQueryKey(generation, organizationId, 'workspaceExtensions', {
					workspaceId,
				}),
				type: 'active',
			});
		} finally {
			if (current()) setBusy(null);
		}
	}
	const data = extensions.isError ? undefined : extensions.data;
	const extensionsBundle: WorkspaceExtensionsPanelProps | undefined = data
		? {
				bundle: {
					...data.bundle,
					workspaceName: workspace.name,
					projections: data.bundle.projections.map((row) => ({
						...row,
						machineLabel: machineLabelsById.get(row.machineId) ?? row.machineLabel,
					})),
				},
				canManageBundle,
				ownedMachineIds,
				editableSkills: data.skills,
				savingBundle: busy !== null,
				saveError: saveError?.workspaceId === workspaceId ? saveError.message : null,
				onDismissSaveError: (): void => setSaveError(null),
				syncingMachineKey: busy?.key ?? null,
				onSaveBundle: (change: SaveWorkspaceBundleInput): void => {
					if (canManageBundle && change.workspaceId === workspaceId)
						void write('save', () =>
							upsertWorkspaceExtensionsBundleWithStepUp({ ...writer, ...change }),
						);
				},
				onSyncMachine: (machineId: string, harness: AccountHarnessKind | null): void => {
					if (ownedMachineIds.includes(machineId))
						void write(machineId + ':' + (harness ?? 'all'), () =>
							triggerWorkspaceExtensionsSyncWithStepUp({ ...writer, machineId, harness }),
						);
				},
			}
		: undefined;
	return {
		selectedWorkspaceId: workspaceId,
		setSelectedWorkspaceId,
		harnessUsageSummary: {
			nowMs,
			machinesHref: input.machinesHref,
			onOpenMachines: input.onOpenMachines,
			view: usage.isError
				? { kind: 'unavailable', message: 'Workspace usage could not be loaded.' }
				: (usage.data ?? { kind: 'loading' }),
		},
		extensionsBundle,
		extensionsLoading: extensions.isPending,
		extensionsUnavailableMessage: extensions.isError
			? 'Workspace skills could not be loaded.'
			: undefined,
	};
}
