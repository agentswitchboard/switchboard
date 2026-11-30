import { defineCatalog } from '@json-render/core';
import { schema } from '@json-render/react';
import { z } from 'zod';

z.config({ jitless: true });

export const DestinationSchema = z.enum([
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
]);

export type SwitchboardDestination = z.infer<typeof DestinationSchema>;

export const ProposalPayloadSchema = z.discriminatedUnion('proposalKind', [
	z.object({
		proposalKind: z.literal('createWorkspace'),
		name: z.string().max(120),
		description: z.string().max(500),
	}),
	z.object({
		proposalKind: z.literal('revokeMachine'),
		enrollmentId: z.string().min(1).max(128),
	}),
	z.object({
		proposalKind: z.literal('removePasskey'),
		passkeyId: z.string().min(1).max(256),
	}),
]);

export type SwitchboardProposalPayload = z.infer<typeof ProposalPayloadSchema>;

/** Closed Switchboard @json-render catalog (Zod v4 jitless). */
export const switchboardCatalog = defineCatalog(schema, {
	components: {
		SectionStack: {
			props: z.object({
				badgeLabel: z.string(),
				badgeTone: z.enum(['positive', 'warning', 'destructive', 'accent', 'composer', 'neutral']),
				title: z.string(),
				subtitle: z.string().optional(),
			}),
			slots: ['default'],
		},
		ClarifyChoices: {
			props: z.object({
				question: z.string(),
				choices: z
					.array(
						z.object({
							id: z.string(),
							label: z.string(),
							tone: z.enum(['secondary', 'destructive']).optional(),
						}),
					)
					.min(2)
					.max(4),
			}),
		},
		EditableWorkspaceProposal: {
			props: z.object({
				proposalId: z.string(),
				organizationName: z.string(),
				initialName: z.string().max(120),
				initialDescription: z.string().max(500),
				confirmLabel: z.string().max(60),
			}),
		},
		StatusNotice: {
			props: z.object({
				tone: z.enum(['info', 'warning', 'destructive']),
				title: z.string(),
				detail: z.string(),
			}),
		},
	},
	actions: {
		'composer.clarify': {
			params: z.object({
				choiceId: z.string(),
			}),
		},
		'composer.clear': {
			params: z.object({}),
		},
		'proposal.discard': {
			params: z.object({
				proposalId: z.string(),
			}),
		},
		'proposal.submitWorkspace': {
			params: z.object({
				proposalId: z.string(),
				name: z.string(),
				description: z.string(),
			}),
		},
		'navigation.open': {
			params: z.object({
				destination: DestinationSchema,
			}),
		},
	},
});
