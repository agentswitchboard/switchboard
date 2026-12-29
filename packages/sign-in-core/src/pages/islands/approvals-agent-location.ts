import {
	buildDeviceCodeHref,
	type ApprovalTypeFilter,
	type ApprovalWorkbenchItem,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';

import {
	approvalsDeeplinkPath,
	parseApprovalRequestId,
} from '#sign-in-core/contracts/sign-in-navigation';

import type { AgentLocalSearchItem } from './agent-surface/agent-local-search';
import type { PublishedAgentLocation } from './agent-surface/use-agent-location';

/** Only Central items may enter public approval metadata. Device codes stay in browser-local rows. */
export function agentItem(
	item: ApprovalWorkbenchItem,
): PublishedAgentLocation['visibleItems'][number] {
	return {
		itemKind: 'approval',
		itemId: item.requestId,
		title: item.label,
	};
}

/**
 * The approval the person looks at. A Portal approval adds its account's alias and its tool, which
 * are no secrets; its arguments are not even part of the item.
 */
export function agentSelection(
	item: ApprovalWorkbenchItem,
): PublishedAgentLocation['visibleItems'][number] {
	const published = agentItem(item);
	return item.kind === 'portalToolApproval' ? { ...published, title: item.question } : published;
}

/** Every loaded approval for `⌘K`. A machine login leads to its own page, by its device link. */
export function approvalSearchItem(
	item: ApprovalWorkbenchItem,
	deviceHref: string,
): AgentLocalSearchItem {
	const detail = [
		item.label,
		item.kind === 'portalToolApproval' ? item.requester : null,
		item.machineLabel,
		item.workspaces.map(({ name }) => name).join(', '),
	]
		.filter(Boolean)
		.join(' · ');
	return {
		label: item.kind === 'machineLogin' ? item.request.machineLabel : item.question,
		detail,
		searchText: item.searchText,
		target:
			item.kind === 'machineLogin'
				? { kind: 'navigate', href: buildDeviceCodeHref(deviceHref, item.requestId) }
				: { kind: 'select-item', itemKind: 'approval', itemId: item.requestId },
	};
}

type ApprovalsFilterChange = {
	readonly status?: 'waiting' | 'terminal' | 'all';
	readonly type?: ApprovalTypeFilter;
};

/** The agent's `set-filter` values: `all` is a status, `all-types` a type. */
export function agentFilterChange(value: string): ApprovalsFilterChange | undefined {
	switch (value) {
		case 'waiting':
		case 'all':
			return { status: value };
		case 'decided':
			return { status: 'terminal' };
		case 'all-types':
		case 'portal':
		case 'agent':
		case 'sessions':
		case 'machines':
			return { type: value };
		case 'machine-login':
			return { status: 'waiting', type: 'machines' };
		default:
			return undefined;
	}
}

/** Shows an approval on the page, or opens its address when the page does not hold it. */
export function openApproval(id: string, reveal: (id: string) => boolean): void {
	const parsed = parseApprovalRequestId(id);
	if (parsed && !reveal(parsed)) location.assign(approvalsDeeplinkPath(parsed));
}

export function publishedApprovalItems(
	items: readonly ApprovalWorkbenchItem[],
	visible: readonly ApprovalWorkbenchItem[],
): PublishedAgentLocation['visibleItems'] {
	const workspaces = new Map<string, string>();
	for (const item of items) {
		if (item.status !== 'waiting') continue;
		for (const workspace of item.workspaces) {
			if (workspaces.size === 10) break;
			if (!workspaces.has(workspace.id)) workspaces.set(workspace.id, workspace.name);
		}
		if (workspaces.size === 10) break;
	}
	return [
		...Array.from(workspaces, ([itemId, title]) => ({ itemKind: 'workspace', itemId, title })),
		...visible
			.filter((item) => item.status === 'waiting' && item.kind !== 'machineLogin')
			.slice(0, 50 - workspaces.size)
			.map(agentItem),
	];
}
