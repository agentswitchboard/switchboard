import type {
	ComposerTaskRequest,
	DetailDrawerSize,
	SwitchboardTaskProviderEnvelope,
	SwitchboardReadOnlySection,
} from '@agent-collaboration/switchboard-auth-ui/catalog';

export const DEFAULT_WORKSPACES = [
	{ id: 'ws-staging', name: 'staging' },
	{ id: 'ws-prod', name: 'production' },
	{ id: 'ws-analytics', name: 'analytics' },
] as const;

export const DEFAULT_PASSKEYS = [
	{ id: 'pk-yubikey-01', label: 'YubiKey 5C Primary' },
	{ id: 'pk-laptop-02', label: 'MacBook Touch ID' },
] as const;

export function makeGoldenRequest(
	index: number,
	prompt: string,
	overrides: {
		readonly destination?: ComposerTaskRequest['location']['page'];
		readonly activeProposalKind?: NonNullable<ComposerTaskRequest['task']['draft']>['cardKind'];
		readonly knownWorkspaces?: readonly { readonly id: string; readonly name: string }[];
		readonly pendingApprovalCount?: number;
	} = {},
): ComposerTaskRequest {
	const suffix = String(index).padStart(12, '0');
	const workspaces = overrides.knownWorkspaces ?? DEFAULT_WORKSPACES;
	return {
		submissionId: `20261202-0000-7000-8000-${suffix}`,
		prompt,
		organizationName: 'Sunstack',
		viewerRole: 'owner',
		location: {
			page: overrides.destination ?? 'approvals',
			selection: null,
			listFilter: null,
			visibleItems: [
				...workspaces.map(({ id, name }) => ({ itemKind: 'workspace', itemId: id, title: name })),
				...DEFAULT_PASSKEYS.map(({ id, label }) => ({
					itemKind: 'passkey',
					itemId: id,
					title: label,
				})),
				...Array.from({ length: overrides.pendingApprovalCount ?? 2 }, (_, number) => ({
					itemKind: 'approval',
					itemId: `approval-${number}`,
					title: 'Pending approval',
				})),
			],
			knownThreads: [],
			knownLiveAgents: [],
			availableCardKinds: ['createWorkspace', 'removePasskey', 'approvalDecision'],
		},
		task: {
			turns: [],
			draft:
				overrides.activeProposalKind === undefined
					? null
					: { cardKind: overrides.activeProposalKind, fields: [] },
		},
	};
}

function goldenReply(
	mode: SwitchboardTaskProviderEnvelope['mode'],
	reply: string,
): SwitchboardTaskProviderEnvelope {
	return {
		mode,
		reply,
		drawerSize: null,
		proposeCard: null,
		fills: [],
		sections: [],
		viewActions: [],
	};
}
export function showApprovalsView(
	title: string,
	filter: 'all' | 'machine-login',
	workspaceId: string | null = null,
): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('show', title),
		sections: [{ kind: 'approvalSummaryList', filter, workspaceId }],
	};
}

export function showTableView(
	title: string,
	tableTitle: string,
	columns: readonly string[],
	rows: readonly (readonly string[])[],
	emptyMessage: string,
): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('show', title),
		sections: [
			{
				kind: 'dataTable',
				title: tableTitle,
				columns: [...columns],
				rows: rows.map((row) => [...row]),
				emptyMessage,
			},
		],
	};
}

export function showNoticeView(
	title: string,
	tone: 'info' | 'warning' | 'destructive',
	noticeTitle: string,
	detail: string,
): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('show', title),
		sections: [{ kind: 'statusNotice', tone, title: noticeTitle, detail }],
	};
}

export function detailDrawerView(
	title: string,
	size: DetailDrawerSize,
	sections: readonly SwitchboardReadOnlySection[],
	removePasskeyId?: string,
): SwitchboardTaskProviderEnvelope {
	const answer =
		removePasskeyId === undefined
			? goldenReply('detail-drawer', title)
			: proposeRemovePasskeyView(removePasskeyId);
	return {
		...answer,
		mode: 'detail-drawer',
		reply: title,
		drawerSize: size,
		sections: [...sections],
	};
}
export function proposeWorkspaceView(
	name: string,
	description: string,
): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('propose', `Create workspace ${name}`),
		proposeCard: { cardKind: 'createWorkspace', targetRef: null, preparedActionId: null },
		fills: [
			{ fieldId: 'name', value: name },
			{ fieldId: 'description', value: description },
		],
	};
}
export function proposeRemovePasskeyView(passkeyId: string): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('propose', 'Review passkey removal'),
		proposeCard: { cardKind: 'removePasskey', targetRef: passkeyId, preparedActionId: null },
		fills: [{ fieldId: 'passkeyId', value: passkeyId }],
	};
}
export function clarifyView(question: string): SwitchboardTaskProviderEnvelope {
	return goldenReply('clarify', question);
}
