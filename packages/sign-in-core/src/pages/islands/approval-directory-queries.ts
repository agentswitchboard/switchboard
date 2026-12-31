import { formatShortId } from '@agent-collaboration/switchboard-auth-ui/admin';
import { isRawUuid } from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import type { OrganizationMachineSummary } from '@agent-collaboration/switchboard-auth-ui/machines';

import { loadDirectoryCalls } from './known-workspaces-query';
import { readPersonApprovalView } from './person-approvals-calls';
import type { RouteReadOptions } from './person-link-query-factories';
import { centralQueryKey } from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
function buildMachineLabelMap(
	machines: readonly OrganizationMachineSummary[],
): ReadonlyMap<string, string> {
	const labels = new Map<string, string>();
	for (const { machineId, enrollmentId, label } of machines) {
		if (label.trim().length === 0 || label === formatShortId(machineId) || isRawUuid(label))
			continue;
		labels.set(machineId, label);
		labels.set(enrollmentId, label);
	}
	return labels;
}
export function focusedApprovalQuery(
	store: PersonLinkStore,
	requestId: string | undefined,
): RouteReadOptions<Awaited<ReturnType<typeof readPersonApprovalView>>> {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'readPersonApproval', {
			requestId,
			shape: 'focus',
		}),
		staleTime: 15_000,
		queryFn: async () => {
			if (!requestId) throw new Error('Missing focused approval');
			const result = await readPersonApprovalView({ link: store.checked, requestId });
			if (result.kind === 'unavailable') throw new Error('Approval unavailable');
			return result;
		},
	};
}
export function approvalsMachineLabelsQuery(
	store: PersonLinkStore,
	nextId: () => string,
): RouteReadOptions<ReadonlyMap<string, string>> {
	const { sessionGeneration, organizationId } = store.getSnapshot();
	return {
		queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationMachines', {
			shape: 'approval-labels',
		}),
		staleTime: 15_000,
		queryFn: async () => {
			const { loadOrganizationMachinesPage } = await loadDirectoryCalls(store);
			const page = await loadOrganizationMachinesPage({ link: store.checked, nextId });
			if (page.kind !== 'loaded') throw new Error('Machine labels unavailable');
			return buildMachineLabelMap(page.machines);
		},
	};
}
