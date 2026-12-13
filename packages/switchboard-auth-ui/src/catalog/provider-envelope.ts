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
		schema.enum.every((value: unknown) => typeof value === 'string')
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

// Combining independent choices can admit cross-kind filters. The original Zod union
// still checks the correlation before a section can enter the stream.
function mergeObjectBranches(first: unknown, next: unknown): Record<string, unknown> | undefined {
	if (!isStrictObjectBranch(first) || !isStrictObjectBranch(next)) return undefined;
	const left = first.properties;
	const right = next.properties;
	if (Object.keys(left).length !== Object.keys(right).length) return undefined;

	const properties = { ...left };
	for (const [key, schema] of Object.entries(left)) {
		if (!Object.hasOwn(right, key)) return undefined;
		if (equalSchemaValues(schema, right[key])) continue;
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
 * - `oneOf` rewritten to `anyOf`, grouping strict objects that differ only in string choices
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
	sections: z.array(SwitchboardReadOnlySectionSchema).max(6),
	viewActions: z.array(TaskStreamViewActionSchema).max(4),
});
export type SwitchboardTaskProviderEnvelope = z.infer<typeof SwitchboardTaskProviderEnvelopeSchema>;
export const SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA = projectStrictProviderJsonSchema(
	z.toJSONSchema(SwitchboardTaskProviderEnvelopeSchema, { target: 'draft-7' }),
);
