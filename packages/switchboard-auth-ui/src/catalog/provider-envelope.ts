import { z } from 'zod';

import { SwitchboardCardKindIdSchema } from './card-declarations/switchboard-card-declarations';
import { TaskStreamViewActionSchema } from './card-declarations/switchboard-task-stream-frames';
import {
	TaskFieldValueSchema,
	DetailDrawerSizeSchema,
	SwitchboardReadOnlySectionSchema,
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
	sections: z.array(SwitchboardReadOnlySectionSchema).max(6),
	viewActions: z.array(TaskStreamViewActionSchema).max(4),
});
export type SwitchboardTaskProviderEnvelope = z.infer<typeof SwitchboardTaskProviderEnvelopeSchema>;
export const SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA = projectStrictProviderJsonSchema(
	z.toJSONSchema(SwitchboardTaskProviderEnvelopeSchema, { target: 'draft-7' }),
);
