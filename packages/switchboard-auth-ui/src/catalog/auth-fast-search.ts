import type { EditableProposal } from '@agent-collaboration/switchboard-genui';
import type { Spec } from '@json-render/core';

import {
	clampComposerContext,
	MAX_COMPOSER_LABEL_LENGTH,
	MAX_COMPOSER_SUBTITLE_LENGTH,
	MAX_COMPOSER_TABLE_ROWS,
	MAX_COMPOSER_TITLE_LENGTH,
	ProposalPayloadSchema,
	truncateComposerText,
	type ComposerDestination,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardProposalPayload,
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
			readonly spec: Spec;
	  }
	| {
			readonly kind: 'workspace';
			readonly workspace: KnownWorkspaceSummary;
			readonly spec: Spec;
	  }
	| {
			readonly kind: 'proposal';
			readonly proposal: EditableProposal<SwitchboardProposalPayload>;
			readonly spec: Spec;
	  };

function buildDestinationSpec(
	destination: ComposerDestination,
	context: AuthFastSearchContext,
): Spec {
	const clamped = clampComposerContext(context);
	switch (destination) {
		case 'approvals':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: truncateComposerText(
								`${String(clamped.pendingApprovalCount)} pending approval${clamped.pendingApprovalCount === 1 ? '' : 's'} in ${clamped.organizationName}`,
								MAX_COMPOSER_TITLE_LENGTH,
							),
							subtitle: 'Review pending requests below.',
						},
						children: ['summary'],
					},
					summary: {
						type: 'ApprovalSummaryList',
						props: { filter: 'all' },
						children: [],
					},
				},
			};
		case 'workspaces':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: truncateComposerText(
								`Workspaces in ${clamped.organizationName}`,
								MAX_COMPOSER_TITLE_LENGTH,
							),
							subtitle: `${String(context.knownWorkspaces.length)} workspace${context.knownWorkspaces.length === 1 ? '' : 's'} available.`,
						},
						children: ['table'],
					},
					table: {
						type: 'DataTable',
						props: {
							title: 'Known workspaces',
							columns: ['Name', 'Workspace ID'],
							rows: clamped.knownWorkspaces
								.slice(0, MAX_COMPOSER_TABLE_ROWS)
								.map((ws) => [
									truncateComposerText(ws.name, 240),
									truncateComposerText(ws.id, 240),
								]),
							emptyMessage: 'No workspaces exist in this organization yet.',
						},
						children: [],
					},
				},
			};
		case 'people':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: truncateComposerText(
								`People in ${clamped.organizationName}`,
								MAX_COMPOSER_TITLE_LENGTH,
							),
							subtitle: 'Manage organization members and pending invitations.',
						},
						children: ['notice'],
					},
					notice: {
						type: 'StatusNotice',
						props: {
							tone: 'info',
							title: 'People directory',
							detail: 'Open People to invite members or review access roles.',
						},
						children: [],
					},
				},
			};
		case 'security':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: truncateComposerText(
								`Security & passkeys in ${clamped.organizationName}`,
								MAX_COMPOSER_TITLE_LENGTH,
							),
							subtitle: `${String(context.knownPasskeys.length)} passkey${context.knownPasskeys.length === 1 ? '' : 's'} registered.`,
						},
						children: ['table'],
					},
					table: {
						type: 'DataTable',
						props: {
							title: 'Registered passkeys',
							columns: ['Passkey', 'Passkey ID'],
							rows: clamped.knownPasskeys
								.slice(0, MAX_COMPOSER_TABLE_ROWS)
								.map((pk) => [
									truncateComposerText(pk.label, 240),
									truncateComposerText(pk.id, 240),
								]),
							emptyMessage: 'No passkeys are registered on this account yet.',
						},
						children: [],
					},
				},
			};
	}
}

function buildProposalSpec(
	proposal: EditableProposal<SwitchboardProposalPayload>,
	subtitle: string | undefined,
	sectionTitle?: string,
): Spec {
	const safeAdvisoryTitle = truncateComposerText(proposal.advisoryTitle, MAX_COMPOSER_LABEL_LENGTH);
	const safeSectionTitle = truncateComposerText(
		sectionTitle ?? proposal.advisoryTitle,
		MAX_COMPOSER_TITLE_LENGTH,
	);
	return {
		root: 'stack',
		elements: {
			stack: {
				type: 'SectionStack',
				props: {
					title: safeSectionTitle,
					...(subtitle === undefined
						? {}
						: { subtitle: truncateComposerText(subtitle, MAX_COMPOSER_SUBTITLE_LENGTH) }),
				},
				children: ['proposal'],
			},
			proposal: {
				type: 'EditableProposalCard',
				props: {
					mode: 'propose',
					payload: proposal.payload,
					advisoryTitle: safeAdvisoryTitle,
					confirmLabel: proposal.confirmLabel,
				},
				children: [],
			},
		},
	};
}

/**
 * Tier-0 0ms local fast-search matcher for Switchboard Auth.
 * Resolves destinations, known workspaces, and deterministic `createWorkspace`/`removePasskey`
 * templates entirely in-browser with zero network calls.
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
			spec: buildProposalSpec(proposal, undefined, 'Review proposed change · Create workspace'),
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
				spec: buildProposalSpec(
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
			spec: buildDestinationSpec(matchedDestination, context),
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
			spec: {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: truncateComposerText(
								`Workspace: ${safeWorkspaceName}`,
								MAX_COMPOSER_TITLE_LENGTH,
							),
							subtitle: truncateComposerText(
								`Showing pending approvals scoped to ${safeWorkspaceName}.`,
								MAX_COMPOSER_SUBTITLE_LENGTH,
							),
						},
						children: ['summary'],
					},
					summary: {
						type: 'ApprovalSummaryList',
						props: {
							filter: 'all',
							workspaceId: truncateComposerText(matchedWorkspace.id, 128),
						},
						children: [],
					},
				},
			},
		};
	}

	return null;
}

export function extractProposalFromSpec(
	spec: Spec,
): EditableProposal<SwitchboardProposalPayload> | null {
	for (const [elementKey, element] of Object.entries(spec.elements)) {
		if (element.type !== 'EditableProposalCard') {
			continue;
		}
		const rawProps: Record<string, unknown> = element.props;
		const parsedPayload = ProposalPayloadSchema.safeParse(rawProps.payload);
		if (!parsedPayload.success) {
			continue;
		}
		const advisoryTitle =
			typeof rawProps.advisoryTitle === 'string' ? rawProps.advisoryTitle : 'Proposal';
		const confirmLabel =
			typeof rawProps.confirmLabel === 'string' ? rawProps.confirmLabel : 'Confirm';
		return {
			proposalId: `spec-${elementKey}-${parsedPayload.data.proposalKind}`,
			payload: parsedPayload.data,
			advisoryTitle,
			confirmLabel,
			destructive: parsedPayload.data.proposalKind === 'removePasskey',
		};
	}
	return null;
}
