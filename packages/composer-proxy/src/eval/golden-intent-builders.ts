import type {
	ComposerTaskRequest,
	DetailDrawerSize,
	SwitchboardTaskProviderEnvelope,
	SwitchboardSection,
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
		readonly visibleItems?: readonly ComposerTaskRequest['location']['visibleItems'][number][];
		readonly pendingApprovalCount?: number;
		readonly listFilter?: ComposerTaskRequest['location']['listFilter'];
	} = {},
): ComposerTaskRequest {
	const suffix = String(index).padStart(12, '0');
	const page = overrides.destination ?? 'approvals';
	function pageItems(): ComposerTaskRequest['location']['visibleItems'] {
		const workspaces = (overrides.knownWorkspaces ?? DEFAULT_WORKSPACES).map(({ id, name }) => ({
			itemKind: 'workspace',
			itemId: id,
			title: name,
		}));
		switch (page) {
			case 'approvals': {
				const count = overrides.pendingApprovalCount ?? 2;
				if (count === 0) return [];
				return [
					...workspaces.slice(0, 10),
					...Array.from({ length: Math.min(count, 50) }, (_, number) => ({
						itemKind: 'approval',
						itemId: `approval-${number}`,
						title: 'Session admission',
					})),
				].slice(0, 50);
			}
			case 'workspaces':
				return workspaces.slice(0, 50);
			case 'security':
				return DEFAULT_PASSKEYS.map(({ id, label }) => ({
					itemKind: 'passkey',
					itemId: id,
					title: label,
				}));
			case 'machines':
				return [{ itemKind: 'machine', itemId: 'mac-build-01', title: 'Build host A' }];
			case 'people':
				return [];
			default:
				return page satisfies never;
		}
	}
	return {
		submissionId: `20261202-0000-7000-8000-${suffix}`,
		prompt,
		organizationName: 'Sunstack',
		viewerRole: 'owner',
		location: {
			page,
			selection: null,
			listFilter: overrides.listFilter ?? null,
			visibleItems: overrides.visibleItems ? [...overrides.visibleItems] : pageItems(),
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
	sections: readonly SwitchboardSection[],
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
export function clarifyView(
	question: string,
	prompts: readonly [string, string, ...string[]],
): SwitchboardTaskProviderEnvelope {
	return {
		...goldenReply('clarify', question),
		sections: [
			{
				kind: 'clarifyChoices',
				question,
				choices: prompts.map((refinedPrompt) => ({
					targetKind: 'general',
					targetTitle: refinedPrompt,
					targetSubtitle: null,
					actionLabel: 'Ask',
					destructive: false,
					refinedPrompt,
				})),
			},
		],
	};
}
