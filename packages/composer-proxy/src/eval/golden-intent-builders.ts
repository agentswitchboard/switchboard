import type {
	ClarifyChoice,
	ClarifyTargetKind,
	ComposerProxyRequest,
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
	overrides: Partial<Omit<ComposerProxyRequest, 'submissionId' | 'prompt'>> = {},
): ComposerProxyRequest {
	const suffix = String(index).padStart(12, '0');
	return {
		submissionId: `20261202-0000-4000-8000-${suffix}`,
		prompt,
		destination: overrides.destination ?? 'approvals',
		organizationName: overrides.organizationName ?? 'Sunstack',
		viewerRole: overrides.viewerRole ?? 'owner',
		activeProposalKind: overrides.activeProposalKind ?? null,
		knownWorkspaces: overrides.knownWorkspaces ?? [...DEFAULT_WORKSPACES],
		knownPasskeys: overrides.knownPasskeys ?? [...DEFAULT_PASSKEYS],
		pendingApprovalCount: overrides.pendingApprovalCount ?? 2,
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
