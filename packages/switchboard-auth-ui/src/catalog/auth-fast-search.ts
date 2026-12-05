import type { EditableProposal, LocalComposerIntent } from '@agent-collaboration/switchboard-genui';

import {
	clampComposerContext,
	MAX_CLARIFY_SUBTITLE_LENGTH,
	MAX_COMPOSER_KEY_VALUE_LENGTH,
	MAX_COMPOSER_LABEL_LENGTH,
	MAX_COMPOSER_SUBTITLE_LENGTH,
	MAX_COMPOSER_TABLE_ROWS,
	MAX_COMPOSER_TITLE_LENGTH,
	truncateComposerText,
	type ComposerDestination,
	type EditableProposalSection,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardComposedView,
	type SwitchboardDetailDrawerView,
	type SwitchboardProposalPayload,
	type SwitchboardProposeView,
	type SwitchboardShowView,
} from './switchboard-catalog';

export interface AuthFastSearchContext {
	readonly organizationName: string;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
}

export type AuthFastSearchHit =
	| {
			readonly kind: 'destination';
			readonly destination: ComposerDestination;
			readonly view: SwitchboardShowView;
	  }
	| {
			readonly kind: 'workspace';
			readonly workspace: KnownWorkspaceSummary;
			readonly view: SwitchboardShowView;
	  }
	| {
			readonly kind: 'detail-drawer';
			readonly view: SwitchboardDetailDrawerView;
	  }
	| {
			readonly kind: 'proposal';
			readonly proposal: EditableProposal<SwitchboardProposalPayload>;
			readonly view: SwitchboardProposeView;
	  };

function buildDestinationView(
	destination: ComposerDestination,
	context: AuthFastSearchContext,
): SwitchboardShowView {
	const clamped = clampComposerContext(context);
	switch (destination) {
		case 'approvals':
			return {
				mode: 'show',
				title: truncateComposerText(
					`${String(clamped.pendingApprovalCount)} pending approval${clamped.pendingApprovalCount === 1 ? '' : 's'} in ${clamped.organizationName}`,
					MAX_COMPOSER_TITLE_LENGTH,
				),
				subtitle: 'Review pending requests below.',
				sections: [
					{
						kind: 'approvalSummaryList',
						filter: 'all',
						workspaceId: null,
					},
				],
			};
		case 'workspaces':
			return {
				mode: 'show',
				title: truncateComposerText(
					`Workspaces in ${clamped.organizationName}`,
					MAX_COMPOSER_TITLE_LENGTH,
				),
				subtitle: `${String(context.knownWorkspaces.length)} workspace${context.knownWorkspaces.length === 1 ? '' : 's'} available.`,
				sections: [
					{
						kind: 'dataTable',
						title: 'Known workspaces',
						columns: ['Name', 'Workspace ID'],
						rows: clamped.knownWorkspaces
							.slice(0, MAX_COMPOSER_TABLE_ROWS)
							.map((ws) => [truncateComposerText(ws.name, 240), truncateComposerText(ws.id, 240)]),
						emptyMessage: 'No workspaces exist in this organization yet.',
					},
				],
			};
		case 'people':
			return {
				mode: 'show',
				title: truncateComposerText(
					`People in ${clamped.organizationName}`,
					MAX_COMPOSER_TITLE_LENGTH,
				),
				subtitle: 'Manage organization members and pending invitations.',
				sections: [
					{
						kind: 'statusNotice',
						tone: 'info',
						title: 'People directory',
						detail: 'Open People to invite members or review access roles.',
					},
				],
			};
		case 'security':
			return {
				mode: 'show',
				title: truncateComposerText(
					`Security & passkeys in ${clamped.organizationName}`,
					MAX_COMPOSER_TITLE_LENGTH,
				),
				subtitle: `${String(context.knownPasskeys.length)} passkey${context.knownPasskeys.length === 1 ? '' : 's'} registered.`,
				sections: [
					{
						kind: 'dataTable',
						title: 'Registered passkeys',
						columns: ['Passkey', 'Passkey ID'],
						rows: clamped.knownPasskeys
							.slice(0, MAX_COMPOSER_TABLE_ROWS)
							.map((pk) => [truncateComposerText(pk.label, 240), truncateComposerText(pk.id, 240)]),
						emptyMessage: 'No passkeys are registered on this account yet.',
					},
				],
			};
	}
}

export function buildProposalView(
	proposal: EditableProposal<SwitchboardProposalPayload>,
	subtitle: string | null,
	sectionTitle?: string,
): SwitchboardProposeView {
	const safeAdvisoryTitle = truncateComposerText(proposal.advisoryTitle, MAX_COMPOSER_LABEL_LENGTH);
	const safeSectionTitle = truncateComposerText(
		sectionTitle ?? proposal.advisoryTitle,
		MAX_COMPOSER_TITLE_LENGTH,
	);
	return {
		mode: 'propose',
		title: safeSectionTitle,
		subtitle:
			subtitle === null ? null : truncateComposerText(subtitle, MAX_COMPOSER_SUBTITLE_LENGTH),
		proposal: {
			kind: 'editableProposal',
			payload: proposal.payload,
			advisoryTitle: safeAdvisoryTitle,
			confirmLabel: proposal.confirmLabel,
		},
	};
}

function buildPasskeyInspectDrawer(
	passkey: KnownPasskeySummary,
	organizationName: string,
): SwitchboardDetailDrawerView {
	const safeLabel = truncateComposerText(passkey.label, MAX_COMPOSER_LABEL_LENGTH);
	const displayId = truncateComposerText(passkey.id, MAX_COMPOSER_KEY_VALUE_LENGTH);
	const trustedId = truncateComposerText(passkey.id, 256);
	const safeOrg = truncateComposerText(organizationName, MAX_COMPOSER_LABEL_LENGTH);
	return {
		mode: 'detail-drawer',
		title: truncateComposerText(`Passkey: ${safeLabel}`, MAX_COMPOSER_TITLE_LENGTH),
		subtitle: 'Read-only passkey inspection. Removal requires explicit confirmation.',
		size: 'md',
		sections: [
			{
				kind: 'keyValueList',
				title: 'Passkey details',
				items: [
					{ label: 'Label', value: safeLabel, monospace: false },
					{ label: 'Passkey ID', value: displayId, monospace: true },
					{ label: 'Organization', value: safeOrg, monospace: false },
				],
			},
		],
		escalateProposal: {
			kind: 'editableProposal',
			payload: {
				proposalKind: 'removePasskey',
				passkeyId: trustedId,
			},
			advisoryTitle: truncateComposerText(`Remove passkey ${safeLabel}`, MAX_COMPOSER_LABEL_LENGTH),
			confirmLabel: 'Remove passkey',
		},
	};
}

function buildWorkspaceInspectDrawer(
	workspace: KnownWorkspaceSummary,
	organizationName: string,
): SwitchboardDetailDrawerView {
	const safeName = truncateComposerText(workspace.name, MAX_COMPOSER_LABEL_LENGTH);
	const safeId = truncateComposerText(workspace.id, 128);
	const safeOrg = truncateComposerText(organizationName, MAX_COMPOSER_LABEL_LENGTH);
	return {
		mode: 'detail-drawer',
		title: truncateComposerText(`Workspace: ${safeName}`, MAX_COMPOSER_TITLE_LENGTH),
		subtitle: truncateComposerText(
			`Read-only details and pending approvals for ${safeName}.`,
			MAX_COMPOSER_SUBTITLE_LENGTH,
		),
		size: 'md',
		sections: [
			{
				kind: 'keyValueList',
				title: 'Workspace metadata',
				items: [
					{ label: 'Workspace', value: safeName, monospace: false },
					{ label: 'Workspace ID', value: safeId, monospace: true },
					{ label: 'Organization', value: safeOrg, monospace: false },
				],
			},
			{
				kind: 'approvalSummaryList',
				filter: 'all',
				workspaceId: safeId,
			},
		],
		escalateProposal: null,
	};
}

/**
 * Tier-0 0ms local fast-search matcher for Switchboard Auth.
 * Resolves destinations, known workspaces, deterministic `inspect` detail drawers,
 * and `createWorkspace`/`removePasskey` proposals entirely in-browser with zero network calls.
 */
export function matchAuthFastSearchHit(
	rawPrompt: string,
	context: AuthFastSearchContext,
): AuthFastSearchHit | null {
	const trimmed = rawPrompt.trim();
	if (trimmed.length === 0) {
		return null;
	}
	const lower = trimmed.toLowerCase();
	const safeOrgName = truncateComposerText(context.organizationName, MAX_COMPOSER_LABEL_LENGTH);

	const inspectPasskeyMatch = /^inspect\s+passkey\s+(.+)$/iu.exec(trimmed);
	if (inspectPasskeyMatch !== null) {
		const targetQuery = (inspectPasskeyMatch[1] ?? '').trim().toLowerCase();
		const matchedPasskey = context.knownPasskeys.find(
			(pk) => pk.id.toLowerCase() === targetQuery || pk.label.toLowerCase() === targetQuery,
		);
		if (matchedPasskey !== undefined) {
			return {
				kind: 'detail-drawer',
				view: buildPasskeyInspectDrawer(matchedPasskey, safeOrgName),
			};
		}
	}

	const inspectEntityMatch = /^inspect\s+(?:workspace\s+)?(.+)$/iu.exec(trimmed);
	if (inspectEntityMatch !== null) {
		const targetQuery = (inspectEntityMatch[1] ?? '').trim().toLowerCase();
		const matchedWorkspace = context.knownWorkspaces.find(
			(ws) => ws.name.toLowerCase() === targetQuery || ws.id.toLowerCase() === targetQuery,
		);
		if (matchedWorkspace !== undefined) {
			return {
				kind: 'detail-drawer',
				view: buildWorkspaceInspectDrawer(matchedWorkspace, safeOrgName),
			};
		}
		const matchedPasskey = context.knownPasskeys.find(
			(pk) => pk.id.toLowerCase() === targetQuery || pk.label.toLowerCase() === targetQuery,
		);
		if (matchedPasskey !== undefined) {
			return {
				kind: 'detail-drawer',
				view: buildPasskeyInspectDrawer(matchedPasskey, safeOrgName),
			};
		}
	}

	const createWsMatch = /^(?:create|new)\s+workspace(?:\s+([a-z0-9][a-z0-9-_ ]{0,60}))?$/iu.exec(
		trimmed,
	);
	if (createWsMatch !== null) {
		const workspaceName = truncateComposerText(
			(createWsMatch[1] ?? '').trim() || 'new-workspace',
			MAX_COMPOSER_LABEL_LENGTH,
		);
		const proposal: EditableProposal<SwitchboardProposalPayload> = {
			proposalId: `local-create-workspace-${workspaceName.toLowerCase().replace(/\s+/gu, '-')}`,
			payload: {
				proposalKind: 'createWorkspace',
				name: workspaceName,
				description: '',
			},
			advisoryTitle: truncateComposerText(
				`Create workspace in ${safeOrgName}`,
				MAX_COMPOSER_LABEL_LENGTH,
			),
			confirmLabel: 'Create workspace',
			destructive: false,
		};
		return {
			kind: 'proposal',
			proposal,
			view: buildProposalView(proposal, null, 'Review proposed change · Create workspace'),
		};
	}

	const removePkMatch = /^(?:remove|delete)\s+passkey\s+(.+)$/iu.exec(trimmed);
	if (removePkMatch !== null) {
		const targetQuery = (removePkMatch[1] ?? '').trim().toLowerCase();
		const matchedPasskey = context.knownPasskeys.find(
			(pk) => pk.id.toLowerCase() === targetQuery || pk.label.toLowerCase() === targetQuery,
		);
		if (matchedPasskey !== undefined) {
			const proposal: EditableProposal<SwitchboardProposalPayload> = {
				proposalId: `local-remove-passkey-${matchedPasskey.id}`,
				payload: {
					proposalKind: 'removePasskey',
					passkeyId: truncateComposerText(matchedPasskey.id, 256),
				},
				advisoryTitle: truncateComposerText(
					`Remove passkey ${matchedPasskey.label}`,
					MAX_COMPOSER_LABEL_LENGTH,
				),
				confirmLabel: 'Remove passkey',
				destructive: true,
			};
			return {
				kind: 'proposal',
				proposal,
				view: buildProposalView(
					proposal,
					'Confirm passkey removal carefully; this cannot be undone.',
				),
			};
		}
	}

	const destinationAliases: Readonly<Record<string, ComposerDestination>> = {
		approvals: 'approvals',
		'pending approvals': 'approvals',
		'show approvals': 'approvals',
		'open approvals': 'approvals',
		workspaces: 'workspaces',
		'show workspaces': 'workspaces',
		'open workspaces': 'workspaces',
		people: 'people',
		members: 'people',
		'open people': 'people',
		security: 'security',
		passkeys: 'security',
		'open security': 'security',
		'security & passkeys': 'security',
	};
	const matchedDestination = destinationAliases[lower];
	if (matchedDestination !== undefined) {
		return {
			kind: 'destination',
			destination: matchedDestination,
			view: buildDestinationView(matchedDestination, context),
		};
	}

	const matchedWorkspace = context.knownWorkspaces.find(
		(ws) =>
			ws.name.toLowerCase() === lower ||
			ws.id.toLowerCase() === lower ||
			`workspace ${ws.name.toLowerCase()}` === lower,
	);
	if (matchedWorkspace !== undefined) {
		const safeWorkspaceName = truncateComposerText(
			matchedWorkspace.name,
			MAX_COMPOSER_LABEL_LENGTH,
		);
		return {
			kind: 'workspace',
			workspace: matchedWorkspace,
			view: {
				mode: 'show',
				title: truncateComposerText(`Workspace: ${safeWorkspaceName}`, MAX_COMPOSER_TITLE_LENGTH),
				subtitle: truncateComposerText(
					`Showing pending approvals scoped to ${safeWorkspaceName}.`,
					MAX_COMPOSER_SUBTITLE_LENGTH,
				),
				sections: [
					{
						kind: 'approvalSummaryList',
						filter: 'all',
						workspaceId: truncateComposerText(matchedWorkspace.id, 128),
					},
				],
			},
		};
	}

	return null;
}

export function buildEditableProposalFromSection(
	section: EditableProposalSection,
	idPrefix = 'composed',
): EditableProposal<SwitchboardProposalPayload> {
	return {
		proposalId: `${idPrefix}-${section.payload.proposalKind}`,
		payload: section.payload,
		advisoryTitle: section.advisoryTitle,
		confirmLabel: section.confirmLabel,
		destructive: section.payload.proposalKind === 'removePasskey',
	};
}

export function extractProposalFromView(
	view: SwitchboardComposedView,
): EditableProposal<SwitchboardProposalPayload> | null {
	if (view.mode !== 'propose') {
		return null;
	}
	return buildEditableProposalFromSection(view.proposal);
}

/**
 * Bounds a locally generated clarify `targetSubtitle` to `ClarifyChoiceSchema`'s limit, so local
 * Clarify views always validate even when they embed a long organization name.
 */
export function truncateClarifySubtitle(
	value: string,
	maxLength: number = MAX_CLARIFY_SUBTITLE_LENGTH,
): string {
	return truncateComposerText(value, maxLength);
}

export function buildLocalComposedView(
	intent: LocalComposerIntent,
	context: {
		readonly organizationName: string;
		readonly pendingApprovalCount: number;
	},
): SwitchboardComposedView {
	switch (intent) {
		case 'show-approvals':
			return {
				mode: 'show',
				title: `${String(context.pendingApprovalCount)} pending approval${context.pendingApprovalCount === 1 ? '' : 's'} in ${context.organizationName}`,
				subtitle: 'Review and decide each pending request below.',
				sections: [
					{
						kind: 'approvalSummaryList',
						filter: 'all',
						workspaceId: null,
					},
					{
						kind: 'statusNotice',
						tone: 'info',
						title: 'Showing pending requests',
						detail: 'Machine logins and pending approval requests update below in real time.',
					},
				],
			};
		case 'propose-workspace':
			return {
				mode: 'propose',
				title: `Create workspace in ${context.organizationName}`,
				subtitle: 'Edit any field before creating.',
				proposal: {
					kind: 'editableProposal',
					payload: {
						proposalKind: 'createWorkspace',
						name: 'staging-mac',
						description: 'Dedicated workspace for Mac Studio autonomous runs',
					},
					advisoryTitle: `Create workspace in ${context.organizationName}`,
					confirmLabel: 'Create workspace',
				},
			};
		case 'clarify-machines':
			return {
				mode: 'clarify',
				title: 'What would you like to do with your Switchboard account?',
				subtitle: null,
				clarify: {
					kind: 'clarifyChoices',
					question: 'Choose an action:',
					choices: [
						{
							targetKind: 'approval',
							targetTitle: 'Pending approvals',
							targetSubtitle: truncateClarifySubtitle(
								`${String(context.pendingApprovalCount)} waiting in ${context.organizationName}`,
							),
							actionLabel: 'Review',
							destructive: false,
							refinedPrompt: 'Show pending approvals',
						},
						{
							targetKind: 'workspace',
							targetTitle: 'New workspace',
							targetSubtitle: null,
							actionLabel: 'Create',
							destructive: false,
							refinedPrompt: 'Create a new workspace',
						},
						{
							targetKind: 'security',
							targetTitle: 'Security settings',
							targetSubtitle: truncateClarifySubtitle(
								'Passkeys, authenticator app, recovery codes',
							),
							actionLabel: 'Open',
							destructive: false,
							refinedPrompt: 'Open security settings',
						},
					],
				},
			};
		default: {
			const unhandled: never = intent;
			throw new Error(`Unhandled local composer intent: ${String(unhandled)}`);
		}
	}
}
