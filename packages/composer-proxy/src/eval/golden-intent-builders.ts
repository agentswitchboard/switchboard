import type {
	ClarifyChoice,
	ClarifyTargetKind,
	ComposerTaskRequest,
	EditableProposalSection,
	SwitchboardComposedView,
	SwitchboardDetailDrawerView,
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

export function showApprovalsView(
	title: string,
	filter: 'all' | 'machine-login',
	workspaceId: string | null = null,
): SwitchboardComposedView {
	return {
		mode: 'show',
		title,
		subtitle: null,
		sections: [{ kind: 'approvalSummaryList', filter, workspaceId }],
	};
}

export function showTableView(
	title: string,
	tableTitle: string,
	columns: readonly string[],
	rows: readonly (readonly string[])[],
	emptyMessage: string,
): SwitchboardComposedView {
	return {
		mode: 'show',
		title,
		subtitle: null,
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
): SwitchboardComposedView {
	return {
		mode: 'show',
		title,
		subtitle: null,
		sections: [{ kind: 'statusNotice', tone, title: noticeTitle, detail }],
	};
}

export function detailDrawerView(
	title: string,
	subtitle: string | null,
	size: SwitchboardDetailDrawerView['size'],
	sections: readonly SwitchboardReadOnlySection[],
	escalateProposal: EditableProposalSection | null = null,
): SwitchboardComposedView {
	return {
		mode: 'detail-drawer',
		title,
		subtitle,
		size,
		sections: [...sections],
		escalateProposal,
	};
}

export function proposeWorkspaceView(name: string, description: string): SwitchboardComposedView {
	return {
		mode: 'propose',
		title: `Create workspace ${name}`,
		subtitle: 'Review details before creating.',
		proposal: {
			kind: 'editableProposal',
			payload: { proposalKind: 'createWorkspace', name, description },
			advisoryTitle: `Create workspace ${name}`,
			confirmLabel: 'Create workspace',
		},
	};
}

export function proposeRemovePasskeyView(
	passkeyId: string,
	advisoryTitle: string,
): SwitchboardComposedView {
	return {
		mode: 'propose',
		title: 'Review passkey removal',
		subtitle: 'Explicit confirmation required.',
		proposal: {
			kind: 'editableProposal',
			payload: { proposalKind: 'removePasskey', passkeyId },
			advisoryTitle,
			confirmLabel: 'Remove passkey',
		},
	};
}

export function clarifyChoice(
	targetKind: ClarifyTargetKind,
	targetTitle: string,
	actionLabel: string,
	refinedPrompt: string,
	options: { readonly targetSubtitle?: string; readonly destructive?: boolean } = {},
): ClarifyChoice {
	return {
		targetKind,
		targetTitle,
		targetSubtitle: options.targetSubtitle ?? null,
		actionLabel,
		destructive: options.destructive ?? false,
		refinedPrompt,
	};
}

export function clarifyView(
	title: string,
	question: string,
	choices: readonly ClarifyChoice[],
): SwitchboardComposedView {
	return {
		mode: 'clarify',
		title,
		subtitle: null,
		clarify: { kind: 'clarifyChoices', question, choices: [...choices] },
	};
}
