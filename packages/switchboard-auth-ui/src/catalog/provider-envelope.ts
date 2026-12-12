import type { ComposerViewValidationResult } from '@agent-collaboration/switchboard-genui';
import { z } from 'zod';

import { SwitchboardCardKindIdSchema } from './card-declarations/switchboard-card-declarations';
import { TaskStreamViewActionSchema } from './card-declarations/switchboard-task-stream-frames';
import {
	ClarifyChoicesSectionSchema,
	TaskFieldValueSchema,
	DetailDrawerSizeSchema,
	EditableProposalSectionSchema,
	SwitchboardComposedViewSchema,
	SwitchboardReadOnlySectionSchema,
	type EditableProposalSection,
	type SwitchboardComposedView,
} from './switchboard-view-schemas';

z.config({ jitless: true });

/**
 * Lean single-root provider envelope schema compatible with Anthropic & OpenAI strict
 * grammar compilers via OpenRouter `response_format.json_schema.strict: true` +
 * `provider: { require_parameters: true }` (P1-6).
 *
 * Canonical runtime bounds and mode-to-field invariants remain strictly enforced by
 * `normalizeProviderEnvelopeToComposedView` -> `SwitchboardComposedViewSchema`.
 */
export const SwitchboardProviderProposalSchema = z.strictObject({
	proposalKind: z.enum(['createWorkspace', 'removePasskey']),
	advisoryTitle: z.string(),
	confirmLabel: z.string(),
	workspaceName: z.string().nullable(),
	workspaceDescription: z.string().nullable(),
	passkeyId: z.string().nullable(),
});

export const SwitchboardProviderEnvelopeSchema = z.strictObject({
	mode: z.enum(['show', 'clarify', 'propose', 'detail-drawer']),
	title: z.string(),
	subtitle: z.string().nullable(),
	drawerSize: DetailDrawerSizeSchema.nullable(),
	clarify: ClarifyChoicesSectionSchema.nullable(),
	proposal: SwitchboardProviderProposalSchema.nullable(),
	sections: z.array(SwitchboardReadOnlySectionSchema),
});

export type SwitchboardProviderProposal = z.infer<typeof SwitchboardProviderProposalSchema>;
export type SwitchboardProviderEnvelope = z.infer<typeof SwitchboardProviderEnvelopeSchema>;

export const ALLOWED_PROVIDER_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
	'mode',
	'title',
	'subtitle',
	'drawerSize',
	'clarify',
	'proposal',
	'sections',
]);

const STRIPPED_PROVIDER_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
	'$schema',
	'minLength',
	'maxLength',
	'minItems',
	'maxItems',
	'minimum',
	'maximum',
	'exclusiveMinimum',
	'exclusiveMaximum',
	'pattern',
	'format',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectNode(node: unknown): unknown {
	if (Array.isArray(node)) {
		return node.map((item) => projectNode(item));
	}
	if (!isRecord(node)) {
		return node;
	}

	// Convert nullable enum `{ type: ['string', 'null'], enum: [...] }` to strict `anyOf`
	if (Array.isArray(node.type) && node.type.includes('null') && Array.isArray(node.enum)) {
		const nonNullTypes = node.type.filter((item) => item !== 'null');
		const nonNullEnum = node.enum.filter((item) => item !== null);
		return {
			anyOf: [
				{
					type: nonNullTypes.length === 1 ? nonNullTypes[0] : nonNullTypes,
					enum: nonNullEnum,
				},
				{ type: 'null' },
			],
		};
	}

	const output: Record<string, unknown> = {};
	for (const [key, rawValue] of Object.entries(node)) {
		if (STRIPPED_PROVIDER_SCHEMA_KEYWORDS.has(key)) {
			continue;
		}
		if (key === 'oneOf') {
			output.anyOf = projectNode(rawValue);
			continue;
		}
		output[key] = projectNode(rawValue);
	}

	if (output.type === 'object' && isRecord(output.properties)) {
		output.additionalProperties = false;
		output.required = Object.keys(output.properties);
	}
	return output;
}

/**
 * Projects a Zod Draft-07 JSON Schema into a lean Anthropic/OpenRouter strict-decoding grammar:
 * - Root `type: 'object'` with `additionalProperties: false` and all keys `required`
 * - `oneOf` rewritten to `anyOf`
 * - Unsupported numeric/length/item constraint keywords stripped (enforced locally by Zod)
 * - Nullable enums expressed via `anyOf: [{ type: 'string', enum: [...] }, { type: 'null' }]`
 */
export function projectStrictProviderJsonSchema(
	rawSchema: unknown,
): Readonly<Record<string, unknown>> {
	const projected = projectNode(rawSchema);
	if (!isRecord(projected)) {
		throw new Error('Expected strict provider JSON schema root to be an object.');
	}
	return projected;
}

export const SWITCHBOARD_PROVIDER_JSON_SCHEMA: Readonly<Record<string, unknown>> =
	projectStrictProviderJsonSchema(
		z.toJSONSchema(SwitchboardProviderEnvelopeSchema, { target: 'draft-7' }),
	);

export const SwitchboardTaskProviderEnvelopeSchema = z.strictObject({
	mode: SwitchboardProviderEnvelopeSchema.shape.mode,
	drawerSize: DetailDrawerSizeSchema.nullable(),
	reply: z.string().max(4000),
	proposeCard: z
		.strictObject({
			cardKind: SwitchboardCardKindIdSchema,
			targetRef: z.string().max(200).nullable(),
			preparedActionId: z.string().max(60).nullable(),
		})
		.nullable(),
	fills: z.array(TaskFieldValueSchema).max(20),
	sections: z.array(SwitchboardReadOnlySectionSchema).max(6),
	viewActions: z.array(TaskStreamViewActionSchema).max(4),
});
export type SwitchboardTaskProviderEnvelope = z.infer<typeof SwitchboardTaskProviderEnvelopeSchema>;
export const SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA = projectStrictProviderJsonSchema(
	z.toJSONSchema(SwitchboardTaskProviderEnvelopeSchema, { target: 'draft-7' }),
);

export type ProviderProposalNormalizationResult =
	| { readonly kind: 'valid'; readonly section: EditableProposalSection }
	| { readonly kind: 'rejected'; readonly issues: readonly string[] };

export function normalizeProviderProposalToSection(
	candidate: unknown,
): ProviderProposalNormalizationResult {
	const parsed = SwitchboardProviderProposalSchema.safeParse(candidate);
	if (!parsed.success) {
		return {
			kind: 'rejected',
			issues: parsed.error.issues.map(
				(issue) =>
					`proposal${issue.path.length > 0 ? `.${issue.path.map(String).join('.')}` : ''}: ${issue.message}`,
			),
		};
	}
	const raw = parsed.data;
	if (raw.proposalKind === 'createWorkspace') {
		if (raw.workspaceName === null || raw.workspaceDescription === null || raw.passkeyId !== null) {
			return {
				kind: 'rejected',
				issues: [
					'proposal: createWorkspace requires non-null workspaceName and workspaceDescription, and null passkeyId',
				],
			};
		}
		const validated = EditableProposalSectionSchema.safeParse({
			kind: 'editableProposal',
			payload: {
				proposalKind: 'createWorkspace',
				name: raw.workspaceName,
				description: raw.workspaceDescription,
			},
			advisoryTitle: raw.advisoryTitle,
			confirmLabel: raw.confirmLabel,
		});
		return validated.success
			? { kind: 'valid', section: validated.data }
			: {
					kind: 'rejected',
					issues: validated.error.issues.map((issue) => `proposal: ${issue.message}`),
				};
	}

	if (raw.passkeyId === null || raw.workspaceName !== null || raw.workspaceDescription !== null) {
		return {
			kind: 'rejected',
			issues: [
				'proposal: removePasskey requires non-null passkeyId, and null workspaceName and workspaceDescription',
			],
		};
	}
	const validated = EditableProposalSectionSchema.safeParse({
		kind: 'editableProposal',
		payload: {
			proposalKind: 'removePasskey',
			passkeyId: raw.passkeyId,
		},
		advisoryTitle: raw.advisoryTitle,
		confirmLabel: raw.confirmLabel,
	});
	return validated.success
		? { kind: 'valid', section: validated.data }
		: {
				kind: 'rejected',
				issues: validated.error.issues.map((issue) => `proposal: ${issue.message}`),
			};
}

/**
 * Validates a raw provider envelope and normalizes it into a canonical `SwitchboardComposedView`,
 * enforcing every mode-to-field invariant and every canonical Zod v4 runtime bound.
 */
export function normalizeProviderEnvelopeToComposedView(
	candidate: unknown,
): ComposerViewValidationResult<SwitchboardComposedView> {
	const envelope = SwitchboardProviderEnvelopeSchema.safeParse(candidate);
	if (!envelope.success) {
		return {
			kind: 'rejected',
			issues: envelope.error.issues.map(
				(issue) =>
					`envelope${issue.path.length > 0 ? `.${issue.path.map(String).join('.')}` : ''}: ${issue.message}`,
			),
		};
	}
	const raw = envelope.data;
	let normalizedCandidate: unknown;

	switch (raw.mode) {
		case 'show':
			if (raw.drawerSize !== null || raw.clarify !== null || raw.proposal !== null) {
				return {
					kind: 'rejected',
					issues: ['envelope: show mode requires drawerSize, clarify, and proposal to be null'],
				};
			}
			normalizedCandidate = {
				mode: 'show',
				title: raw.title,
				subtitle: raw.subtitle,
				sections: raw.sections,
			};
			break;

		case 'clarify':
			if (
				raw.drawerSize !== null ||
				raw.clarify === null ||
				raw.proposal !== null ||
				raw.sections.length > 0
			) {
				return {
					kind: 'rejected',
					issues: [
						'envelope: clarify mode requires clarify != null, empty sections, and null drawerSize/proposal',
					],
				};
			}
			normalizedCandidate = {
				mode: 'clarify',
				title: raw.title,
				subtitle: raw.subtitle,
				clarify: raw.clarify,
			};
			break;

		case 'propose': {
			if (
				raw.drawerSize !== null ||
				raw.clarify !== null ||
				raw.proposal === null ||
				raw.sections.length > 0
			) {
				return {
					kind: 'rejected',
					issues: [
						'envelope: propose mode requires proposal != null, empty sections, and null drawerSize/clarify',
					],
				};
			}
			const normalizedProposal = normalizeProviderProposalToSection(raw.proposal);
			if (normalizedProposal.kind === 'rejected') {
				return normalizedProposal;
			}
			normalizedCandidate = {
				mode: 'propose',
				title: raw.title,
				subtitle: raw.subtitle,
				proposal: normalizedProposal.section,
			};
			break;
		}

		case 'detail-drawer': {
			if (raw.drawerSize === null || raw.clarify !== null) {
				return {
					kind: 'rejected',
					issues: ['envelope: detail-drawer mode requires non-null drawerSize and null clarify'],
				};
			}
			let escalateProposal: EditableProposalSection | null = null;
			if (raw.proposal !== null) {
				const normalizedEscalation = normalizeProviderProposalToSection(raw.proposal);
				if (normalizedEscalation.kind === 'rejected') {
					return normalizedEscalation;
				}
				escalateProposal = normalizedEscalation.section;
			}
			normalizedCandidate = {
				mode: 'detail-drawer',
				title: raw.title,
				subtitle: raw.subtitle,
				size: raw.drawerSize,
				sections: raw.sections,
				escalateProposal,
			};
			break;
		}
	}

	const canonical = SwitchboardComposedViewSchema.safeParse(normalizedCandidate);
	if (!canonical.success) {
		return {
			kind: 'rejected',
			issues: canonical.error.issues.map(
				(issue) =>
					`view${issue.path.length > 0 ? `.${issue.path.map(String).join('.')}` : ''}: ${issue.message}`,
			),
		};
	}
	return { kind: 'valid', view: canonical.data };
}

function editableProposalToProviderProposal(
	section: EditableProposalSection,
): SwitchboardProviderProposal {
	if (section.payload.proposalKind === 'createWorkspace') {
		return {
			proposalKind: 'createWorkspace',
			advisoryTitle: section.advisoryTitle,
			confirmLabel: section.confirmLabel,
			workspaceName: section.payload.name,
			workspaceDescription: section.payload.description,
			passkeyId: null,
		};
	}
	return {
		proposalKind: 'removePasskey',
		advisoryTitle: section.advisoryTitle,
		confirmLabel: section.confirmLabel,
		workspaceName: null,
		workspaceDescription: null,
		passkeyId: section.payload.passkeyId,
	};
}

export function composeViewToProviderEnvelope(
	view: SwitchboardComposedView,
): SwitchboardProviderEnvelope {
	switch (view.mode) {
		case 'show':
			return {
				mode: 'show',
				title: view.title,
				subtitle: view.subtitle,
				drawerSize: null,
				clarify: null,
				proposal: null,
				sections: [...view.sections],
			};
		case 'clarify':
			return {
				mode: 'clarify',
				title: view.title,
				subtitle: view.subtitle,
				drawerSize: null,
				clarify: view.clarify,
				proposal: null,
				sections: [],
			};
		case 'propose':
			return {
				mode: 'propose',
				title: view.title,
				subtitle: view.subtitle,
				drawerSize: null,
				clarify: null,
				proposal: editableProposalToProviderProposal(view.proposal),
				sections: [],
			};
		case 'detail-drawer':
			return {
				mode: 'detail-drawer',
				title: view.title,
				subtitle: view.subtitle,
				drawerSize: view.size,
				clarify: null,
				proposal:
					view.escalateProposal === null
						? null
						: editableProposalToProviderProposal(view.escalateProposal),
				sections: [...view.sections],
			};
		default: {
			const exhaustive: never = view;
			return exhaustive;
		}
	}
}
