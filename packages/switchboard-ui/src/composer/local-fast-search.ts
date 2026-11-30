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
							badgeLabel: 'Approvals',
							badgeTone: 'positive',
							title: `${String(context.pendingApprovalCount)} pending approval${context.pendingApprovalCount === 1 ? '' : 's'} in ${context.organizationName}`,
							subtitle: 'Review and decide each pending request below.',
						},
						children: ['notice'],
					},
					notice: {
						type: 'StatusNotice',
						props: {
							tone: 'info',
							title: 'Showing pending requests',
							detail: 'Machine logins and agent permission requests update below in real time.',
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
							badgeLabel: 'Draft',
							badgeTone: 'composer',
							title: `Create workspace in ${context.organizationName}`,
							subtitle: 'Edit any field before creating.',
						},
						children: ['proposal'],
					},
					proposal: {
						type: 'EditableWorkspaceProposal',
						props: {
							proposalId: 'prop-create-workspace',
							organizationName: context.organizationName,
							initialName: 'staging-mac',
							initialDescription: 'Dedicated workspace for Mac Studio autonomous runs',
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
							badgeLabel: 'Machines',
							badgeTone: 'accent',
							title: 'What would you like to do with your machines?',
						},
						children: ['choices'],
					},
					choices: {
						type: 'ClarifyChoices',
						props: {
							question: 'Choose an action:',
							choices: [
								{ id: 'enroll', label: 'Enroll a new Mac', tone: 'secondary' },
								{ id: 'topology', label: 'View machine map', tone: 'secondary' },
								{ id: 'revoke', label: 'Revoke mac-studio-01', tone: 'destructive' },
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
