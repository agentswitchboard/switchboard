import type { Spec } from '@json-render/core';

export type LocalComposerIntent = 'show-approvals' | 'propose-workspace' | 'clarify-machines';

export function buildLocalComposedSpec(
	intent: LocalComposerIntent,
	context: {
		readonly organizationName: string;
		readonly pendingApprovalCount: number;
	},
): Spec {
	switch (intent) {
		case 'show-approvals':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: `${String(context.pendingApprovalCount)} pending approval${context.pendingApprovalCount === 1 ? '' : 's'} in ${context.organizationName}`,
							subtitle: 'Review and decide each pending request below.',
						},
						children: ['summary', 'notice'],
					},
					summary: {
						type: 'ApprovalSummaryList',
						props: {
							filter: 'all',
						},
						children: [],
					},
					notice: {
						type: 'StatusNotice',
						props: {
							tone: 'info',
							title: 'Showing pending requests',
							detail: 'Machine logins and pending approval requests update below in real time.',
						},
						children: [],
					},
				},
			};
		case 'propose-workspace':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: `Create workspace in ${context.organizationName}`,
							subtitle: 'Edit any field before creating.',
						},
						children: ['proposal'],
					},
					proposal: {
						type: 'EditableProposalCard',
						props: {
							mode: 'propose',
							payload: {
								proposalKind: 'createWorkspace',
								name: 'staging-mac',
								description: 'Dedicated workspace for Mac Studio autonomous runs',
							},
							advisoryTitle: `Create workspace in ${context.organizationName}`,
							confirmLabel: 'Create workspace',
						},
						children: [],
					},
				},
			};
		case 'clarify-machines':
			return {
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: {
							title: 'What would you like to do with your Switchboard account?',
						},
						children: ['choices'],
					},
					choices: {
						type: 'ClarifyChoices',
						props: {
							question: 'Choose an action:',
							choices: [
								{
									label: 'Review pending approvals',
									refinedPrompt: 'Show pending approvals',
								},
								{
									label: 'Create a workspace',
									refinedPrompt: 'Create a new workspace',
								},
								{
									label: 'Open security settings',
									refinedPrompt: 'Open security settings',
								},
							],
						},
						children: [],
					},
				},
			};
		default: {
			const unhandled: never = intent;
			throw new Error(`Unhandled local composer intent: ${String(unhandled)}`);
		}
	}
}

export function matchPromptToLocalIntent(prompt: string): LocalComposerIntent {
	const normalized = prompt.trim().toLowerCase();
	if (normalized.includes('workspace') || normalized.includes('create')) {
		return 'propose-workspace';
	}
	if (
		normalized.includes('mac') ||
		normalized.includes('machine') ||
		normalized.includes('connect') ||
		normalized.includes('revoke') ||
		normalized.includes('topology')
	) {
		return 'clarify-machines';
	}
	return 'show-approvals';
}
