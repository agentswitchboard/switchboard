import { z } from 'zod';

import { SwitchboardCardKindIdSchema } from './card-declarations/switchboard-card-declarations';
import { TaskStreamViewActionSchema } from './card-declarations/switchboard-task-stream-frames';
import {
	ClarifyChoiceSchema,
	ComposerDestinationSchema,
	KeyValueItemSchema,
	MAX_COMPOSER_TITLE_LENGTH,
	TimelineEntrySchema,
	type SwitchboardSection,
	TaskFieldValueSchema,
	DetailDrawerSizeSchema,
	SwitchboardSectionSchema,
} from './switchboard-view-schemas';

z.config({ jitless: true });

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

function nullableScalarType(branches: readonly unknown[]): string | undefined {
	if (branches.length !== 2) return undefined;
	const [first, second] = branches;
	if (
		!isRecord(first) ||
		!isRecord(second) ||
		Object.keys(first).length !== 1 ||
		Object.keys(second).length !== 1
	) {
		return undefined;
	}
	const scalar =
		first.type === 'null' ? second.type : second.type === 'null' ? first.type : undefined;
	return typeof scalar === 'string' && ['string', 'number', 'integer', 'boolean'].includes(scalar)
		? scalar
		: undefined;
}

function equalSchemaValues(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if (Array.isArray(left) && Array.isArray(right)) {
		return (
			left.length === right.length &&
			left.every((item: unknown, index: number) => equalSchemaValues(item, right[index]))
		);
	}
	if (!isRecord(left) || !isRecord(right)) return false;
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every(
			(key: string) => Object.hasOwn(right, key) && equalSchemaValues(left[key], right[key]),
		)
	);
}

function stringChoices(schema: unknown): readonly string[] | undefined {
	if (!isRecord(schema) || schema.type !== 'string' || Object.keys(schema).length !== 2)
		return undefined;
	if (typeof schema.const === 'string') return [schema.const];
	if (
		Array.isArray(schema.enum) &&
		schema.enum.length > 0 &&
		schema.enum.every((value: unknown): value is string => typeof value === 'string')
	) {
		return schema.enum;
	}
	return undefined;
}

function isStrictObjectBranch(
	branch: unknown,
): branch is Record<string, unknown> & { properties: Record<string, unknown> } {
	// projectNode derives required from properties, so equal keys also guarantee equal required sets.
	return (
		isRecord(branch) &&
		branch.type === 'object' &&
		branch.additionalProperties === false &&
		isRecord(branch.properties) &&
		Array.isArray(branch.required) &&
		Object.keys(branch).length === 4
	);
}

// Merging two differing fields would allow combinations neither branch accepts.
function mergeObjectBranches(first: unknown, next: unknown): Record<string, unknown> | undefined {
	if (!isStrictObjectBranch(first) || !isStrictObjectBranch(next)) return undefined;
	const left = first.properties;
	const right = next.properties;
	if (Object.keys(left).length !== Object.keys(right).length) return undefined;

	const properties = { ...left };
	let mergedChoice = false;
	for (const [key, schema] of Object.entries(left)) {
		if (!Object.hasOwn(right, key)) return undefined;
		if (equalSchemaValues(schema, right[key])) continue;
		if (mergedChoice) return undefined;
		mergedChoice = true;
		const earlier = stringChoices(schema);
		const later = stringChoices(right[key]);
		if (!earlier || !later) return undefined;
		const values = [...new Set([...earlier, ...later])];
		properties[key] =
			values.length === 1 ? { type: 'string', const: values[0] } : { type: 'string', enum: values };
	}
	return { ...first, properties };
}

function mergeCompatibleBranches(branches: readonly unknown[]): unknown[] {
	const merged: unknown[] = [];
	for (const branch of branches) {
		let index = 0;
		for (; index < merged.length; index += 1) {
			const combined = mergeObjectBranches(merged[index], branch);
			if (combined) {
				merged[index] = combined;
				break;
			}
		}
		if (index === merged.length) merged.push(branch);
	}
	return merged;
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
	if (Array.isArray(output.anyOf)) {
		if (Object.keys(output).length === 1) {
			const scalar = nullableScalarType(output.anyOf);
			if (scalar !== undefined) return { type: [scalar, 'null'] };
		}
		output.anyOf = mergeCompatibleBranches(output.anyOf);
	}
	return output;
}

/**
 * Projects a Zod Draft-07 JSON Schema into a lean Anthropic/OpenRouter strict-decoding grammar:
 * - Root `type: 'object'` with `additionalProperties: false` and all keys `required`
 * - `oneOf` rewritten to `anyOf`, grouping strict objects that differ in at most one string choice
 * - Plain nullable scalars expressed as a type array to avoid nested unions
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

export const SwitchboardTaskProviderEnvelopeSchema = z.strictObject({
	mode: z.enum(['show', 'propose', 'clarify', 'detail-drawer']),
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
	sections: z.array(SwitchboardSectionSchema).max(6),
	viewActions: z.array(TaskStreamViewActionSchema).max(4),
});
export type SwitchboardTaskProviderEnvelope = z.infer<typeof SwitchboardTaskProviderEnvelopeSchema>;

// The provider grammar reserves empty strings for absent values. Canonical frames keep nulls.
const SwitchboardTaskProviderWireDrawerSizeSchema = z.enum(['', ...DetailDrawerSizeSchema.options]);
const proposalFields = SwitchboardTaskProviderEnvelopeSchema.shape.proposeCard.unwrap().shape;
const SwitchboardTaskProviderWireProposeCardSchema = z.strictObject({
	cardKind: z.enum(['', ...SwitchboardCardKindIdSchema.options]),
	targetRef: proposalFields.targetRef.unwrap(),
	preparedActionId: proposalFields.preparedActionId.unwrap(),
});
const wireFilterIdSchema = z.string().max(128);
const SwitchboardTaskProviderWireSectionSchema = z.strictObject({
	kind: z.enum([
		'clarifyChoices',
		'dataTable',
		'approvalSummaryList',
		'boardInboxList',
		'liveAgentsList',
		'statusNotice',
		'keyValueList',
		'timelineList',
	]),
	title: z.string().max(MAX_COMPOSER_TITLE_LENGTH),
	question: z.string().max(200),
	detail: z.string().max(400),
	emptyMessage: z.string().max(200),
	tone: z.enum(['', 'info', 'warning', 'destructive']),
	approvalFilter: z.enum(['', 'all', 'machine-login']),
	boardFilter: z.enum(['', 'all', 'needs-you', 'active']),
	liveness: z.enum(['', 'all', 'active', 'idle', 'offline']),
	workspaceId: wireFilterIdSchema,
	machineId: wireFilterIdSchema,
	columns: z.array(z.string().min(1).max(60)).max(6),
	rows: z.array(z.array(z.string().max(240)).max(6)).max(50),
	items: z.array(KeyValueItemSchema).max(20),
	entries: z
		.array(TimelineEntrySchema.extend({ detail: TimelineEntrySchema.shape.detail.unwrap() }))
		.max(25),
	choices: z
		.array(
			ClarifyChoiceSchema.extend({
				targetSubtitle: ClarifyChoiceSchema.shape.targetSubtitle.unwrap(),
			}),
		)
		.max(4),
});
const SwitchboardTaskProviderWireViewActionSchema = z.strictObject({
	kind: z.enum(['go-to-page', 'set-filter', 'select-item', 'open-detail']),
	page: z.enum(['', ...ComposerDestinationSchema.options]),
	filterId: z.string().max(40),
	value: z.string().max(120),
	itemKind: z.string().max(40),
	itemId: z.string().max(200),
});

export const SwitchboardTaskProviderWireEnvelopeSchema =
	SwitchboardTaskProviderEnvelopeSchema.extend({
		drawerSize: SwitchboardTaskProviderWireDrawerSizeSchema,
		proposeCard: SwitchboardTaskProviderWireProposeCardSchema,
		sections: z.array(SwitchboardTaskProviderWireSectionSchema).max(6),
		viewActions: z.array(SwitchboardTaskProviderWireViewActionSchema).max(4),
	});
export type SwitchboardTaskProviderWireEnvelope = z.infer<
	typeof SwitchboardTaskProviderWireEnvelopeSchema
>;
// Only the composer proxy sends this, so a page's bundle must be free to leave it out: the pages carry
// no JSON Schema generator (`tsdown.island.config.ts` in `sign-in-core`).
export const SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA =
	/* @__PURE__ */ projectStrictProviderJsonSchema(
		/* @__PURE__ */ z.toJSONSchema(SwitchboardTaskProviderWireEnvelopeSchema, {
			target: 'draft-7',
		}),
	);

type WireSection = SwitchboardTaskProviderWireEnvelope['sections'][number];
type WireViewAction = SwitchboardTaskProviderWireEnvelope['viewActions'][number];
type CanonicalViewAction = SwitchboardTaskProviderEnvelope['viewActions'][number];

function projectDrawerSize(
	size: SwitchboardTaskProviderWireEnvelope['drawerSize'],
): SwitchboardTaskProviderEnvelope['drawerSize'] {
	return size === '' ? null : size;
}

function projectProposeCard(
	card: SwitchboardTaskProviderWireEnvelope['proposeCard'],
): SwitchboardTaskProviderEnvelope['proposeCard'] {
	if (card.cardKind === '') return null;
	return {
		cardKind: card.cardKind,
		targetRef: card.targetRef || null,
		preparedActionId: card.preparedActionId || null,
	};
}

// An empty filter or tone is legal on the wire. Only the canonical parser can accept a section.
type ProjectedSection<Section extends SwitchboardSection = SwitchboardSection> = {
	[Field in keyof Section]: Field extends 'filter' | 'tone' | 'liveness'
		? Section[Field] | ''
		: Section[Field];
};
function projectSection(section: WireSection): ProjectedSection {
	const { kind, title, question, detail, emptyMessage, tone, columns, rows, items, liveness } =
		section;
	const workspaceId = section.workspaceId || null;
	switch (kind) {
		case 'approvalSummaryList':
			return { kind, filter: section.approvalFilter, workspaceId };
		case 'boardInboxList':
			return { kind, filter: section.boardFilter, workspaceId };
		case 'liveAgentsList':
			return { kind, workspaceId, machineId: section.machineId || null, liveness };
		case 'timelineList':
			return {
				kind,
				title,
				entries: section.entries.map((entry) => ({ ...entry, detail: entry.detail || null })),
			};
		case 'clarifyChoices':
			return {
				kind,
				question,
				choices: section.choices.map((choice) => ({
					...choice,
					targetSubtitle: choice.targetSubtitle || null,
				})),
			};
		case 'dataTable':
			return { kind, title, columns, rows, emptyMessage: emptyMessage || 'No items to show.' };
		case 'statusNotice':
			return { kind, title, tone, detail };
		case 'keyValueList':
			return { kind, title, items };
		default:
			return kind satisfies never;
	}
}

// A provider can populate inactive fields. Only the active fields reach canonical validation.
function projectViewAction(
	action: WireViewAction,
):
	| Exclude<CanonicalViewAction, { kind: 'go-to-page' }>
	| { kind: 'go-to-page'; page: WireViewAction['page'] } {
	const { kind, page, filterId, value, itemKind, itemId } = action;
	switch (kind) {
		case 'go-to-page':
			return { kind, page };
		case 'set-filter':
			return { kind, filterId, value };
		case 'select-item':
		case 'open-detail':
			return { kind, itemKind, itemId };
		default:
			return kind satisfies never;
	}
}

const normalizedDrawerSize =
	SwitchboardTaskProviderWireDrawerSizeSchema.transform(projectDrawerSize);
const normalizedProposeCard = SwitchboardTaskProviderWireProposeCardSchema.transform(
	projectProposeCard,
).pipe(SwitchboardTaskProviderEnvelopeSchema.shape.proposeCard);
const normalizedSection =
	SwitchboardTaskProviderWireSectionSchema.transform(projectSection).pipe(SwitchboardSectionSchema);
const normalizedViewAction = SwitchboardTaskProviderWireViewActionSchema.transform(
	projectViewAction,
).pipe(TaskStreamViewActionSchema);
const normalizedEnvelope = SwitchboardTaskProviderWireEnvelopeSchema.transform((wire) => ({
	...wire,
	drawerSize: projectDrawerSize(wire.drawerSize),
	proposeCard: projectProposeCard(wire.proposeCard),
	sections: wire.sections.map(projectSection),
	viewActions: wire.viewActions.map(projectViewAction),
})).pipe(SwitchboardTaskProviderEnvelopeSchema);

export function normalizeProviderWireDrawerSize(
	raw: unknown,
): z.ZodSafeParseResult<SwitchboardTaskProviderEnvelope['drawerSize']> {
	return normalizedDrawerSize.safeParse(raw);
}

export function normalizeProviderWireProposeCard(
	raw: unknown,
): z.ZodSafeParseResult<SwitchboardTaskProviderEnvelope['proposeCard']> {
	return normalizedProposeCard.safeParse(raw);
}

export function normalizeProviderWireSection(
	raw: unknown,
): z.ZodSafeParseResult<SwitchboardSection> {
	return normalizedSection.safeParse(raw);
}

export function normalizeProviderWireViewAction(
	raw: unknown,
): z.ZodSafeParseResult<CanonicalViewAction> {
	return normalizedViewAction.safeParse(raw);
}

export function normalizeProviderWireEnvelope(
	raw: unknown,
): z.ZodSafeParseResult<SwitchboardTaskProviderEnvelope> {
	return normalizedEnvelope.safeParse(raw);
}

function encodeWireSection(section: SwitchboardSection): WireSection {
	return {
		kind: section.kind,
		title: 'title' in section ? section.title : '',
		question: section.kind === 'clarifyChoices' ? section.question : '',
		detail: section.kind === 'statusNotice' ? section.detail : '',
		emptyMessage: section.kind === 'dataTable' ? section.emptyMessage : '',
		tone: section.kind === 'statusNotice' ? section.tone : '',
		approvalFilter: section.kind === 'approvalSummaryList' ? section.filter : '',
		boardFilter: section.kind === 'boardInboxList' ? section.filter : '',
		liveness: section.kind === 'liveAgentsList' ? section.liveness : '',
		workspaceId: 'workspaceId' in section ? (section.workspaceId ?? '') : '',
		machineId: section.kind === 'liveAgentsList' ? (section.machineId ?? '') : '',
		columns: section.kind === 'dataTable' ? section.columns : [],
		rows: section.kind === 'dataTable' ? section.rows : [],
		items: section.kind === 'keyValueList' ? section.items : [],
		entries:
			section.kind === 'timelineList'
				? section.entries.map((entry) => ({ ...entry, detail: entry.detail ?? '' }))
				: [],
		choices:
			section.kind === 'clarifyChoices'
				? section.choices.map((choice) => ({
						...choice,
						targetSubtitle: choice.targetSubtitle ?? '',
					}))
				: [],
	};
}

function encodeWireViewAction(action: CanonicalViewAction): WireViewAction {
	return {
		kind: action.kind,
		page: action.kind === 'go-to-page' ? action.page : '',
		filterId: action.kind === 'set-filter' ? action.filterId : '',
		value: action.kind === 'set-filter' ? action.value : '',
		itemKind: 'itemKind' in action ? action.itemKind : '',
		itemId: 'itemId' in action ? action.itemId : '',
	};
}

/** @internal Test/eval encoder for wire-format fixtures. */
export function encodeProviderWireEnvelope(
	canonical: SwitchboardTaskProviderEnvelope,
): SwitchboardTaskProviderWireEnvelope {
	const card = canonical.proposeCard;
	return {
		mode: canonical.mode,
		drawerSize: canonical.drawerSize ?? '',
		reply: canonical.reply,
		proposeCard: {
			cardKind: card?.cardKind ?? '',
			targetRef: card?.targetRef ?? '',
			preparedActionId: card?.preparedActionId ?? '',
		},
		fills: canonical.fills,
		sections: canonical.sections.map(encodeWireSection),
		viewActions: canonical.viewActions.map(encodeWireViewAction),
	};
}
