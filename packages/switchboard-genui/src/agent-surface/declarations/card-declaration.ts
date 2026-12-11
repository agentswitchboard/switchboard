import { z } from 'zod';

z.config({ jitless: true });

/**
 * One field a card kind lets the agent fill. `valueSchema` is the only authority on which values
 * the field accepts: a fill is checked against it before it applies, and the tool description the
 * model reads is generated from it, so the two can never disagree (R10).
 */
export interface CardFieldDeclaration {
	readonly fieldId: string;
	readonly label: string;
	/**
	 * Must be expressible in JSON Schema (no transforms, no custom checks): see `toToolDescription`.
	 * A string with a length limit must be built with `cardStringSchema`, so the field and the
	 * emitted JSON Schema both count Unicode code points (R10, V6); `z.string().max()` counts UTF-16
	 * units and would let the schema accept values the field refuses.
	 */
	readonly valueSchema: z.ZodType<string>;
	/** Never sent to the agent and never fillable by it (R17). */
	readonly secret: boolean;
	readonly multiline?: boolean;
	readonly placeholder?: string;
}

/** One button on the card. A `commit` action runs only from the person's own press (R9). */
export interface CardActionDeclaration {
	readonly actionId: string;
	readonly label: string;
	readonly effect: 'view' | 'commit';
	/** Pressing it first opens the trusted destructive confirmation dialog. */
	readonly destructive: boolean;
}

/**
 * What a card kind tells the agent, declared once per kind (E5): its id, one sentence on what it
 * does, its fields with their allowed values and its actions. Modelled on a WebMCP tool (D13).
 */
export interface CardDeclaration<Kind extends string = string> {
	readonly cardKind: Kind;
	/** What the person sees as the card's heading. */
	readonly title: string;
	/** One sentence for the model on what the card does. */
	readonly description: string;
	readonly fields: readonly CardFieldDeclaration[];
	readonly actions: readonly CardActionDeclaration[];
}

/** The number of Unicode code points in a string, as JSON Schema counts a string's length. */
export function countUnicodeCodePoints(value: string): number {
	let count = 0;
	for (const _codePoint of value) count += 1;
	return count;
}

export interface CardStringSchemaOptions {
	/** In Unicode code points. */
	readonly minLength?: number;
	/** In Unicode code points. */
	readonly maxLength?: number;
	/**
	 * Must carry exactly the `u` flag (`pattern.flags === 'u'`). JSON Schema emits only the
	 * pattern's source and evaluates it with Unicode semantics, so any other flag (`i`, `s`, `m`,
	 * `g`, `y`, `v`, `d`) would be lost, and a flagless pattern would read astral characters as two
	 * units: either way the field would accept values the tool schema refuses (R10, V6).
	 */
	readonly pattern?: RegExp;
}

function requireLengthBound(name: string, bound: number | undefined): void {
	if (bound !== undefined && (!Number.isInteger(bound) || bound < 0)) {
		throw new Error(
			`cardStringSchema ${name} must be a non-negative integer, got ${String(bound)}.`,
		);
	}
}

/**
 * A card field's string schema whose length limits count Unicode code points, exactly as JSON
 * Schema's `minLength` and `maxLength` do. The limits are checked by code-point refinements and
 * carried to `z.toJSONSchema` as metadata, so the field and the tool schema accept the same
 * values across all of Unicode (R10, V6). Throws on a negative, fractional or inverted bound, and
 * on any `pattern` whose flags are not exactly `u`.
 */
export function cardStringSchema(options: CardStringSchemaOptions = {}): z.ZodType<string> {
	const { minLength, maxLength, pattern } = options;
	requireLengthBound('minLength', minLength);
	requireLengthBound('maxLength', maxLength);
	if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
		throw new Error(
			`cardStringSchema minLength ${String(minLength)} is greater than maxLength ${String(maxLength)}.`,
		);
	}
	if (pattern !== undefined && pattern.flags !== 'u') {
		throw new Error(
			`cardStringSchema pattern must use only the "u" flag so JSON Schema evaluates it identically, got "${pattern.flags}".`,
		);
	}
	let schema = z.string();
	if (pattern !== undefined) schema = schema.regex(pattern);
	const lengthLimits: Record<string, number> = {};
	if (minLength !== undefined) {
		schema = schema.refine((value) => countUnicodeCodePoints(value) >= minLength, {
			message: `Must be at least ${String(minLength)} characters.`,
		});
		lengthLimits['minLength'] = minLength;
	}
	if (maxLength !== undefined) {
		schema = schema.refine((value) => countUnicodeCodePoints(value) <= maxLength, {
			message: `Must be at most ${String(maxLength)} characters.`,
		});
		lengthLimits['maxLength'] = maxLength;
	}
	return Object.keys(lengthLimits).length > 0 ? schema.meta(lengthLimits) : schema;
}

/** Keeps a declaration's literal card kind, field ids and action ids in its type. */
export function defineCardDeclaration<const T extends CardDeclaration>(declaration: T): T {
	return declaration;
}

/** A JSON Schema document as `z.toJSONSchema` emits it. */
export type JsonSchemaObject = Readonly<Record<string, unknown>>;

/** The WebMCP tool shape: a name, a one-sentence description and a JSON Schema for its input. */
export interface ToolDescription {
	/** The card kind. */
	readonly name: string;
	readonly description: string;
	readonly inputSchema: JsonSchemaObject;
}

/**
 * Converts a declaration into a WebMCP-shaped tool description. The input schema is one strict
 * object whose properties are the non-secret fields, each optional (the agent fills any subset)
 * and each carrying every limit of its `valueSchema`; secret fields are left out, so the schema
 * itself refuses them. Throws when a field schema holds something JSON Schema cannot express,
 * rather than emit a schema that accepts values the declaration refuses.
 */
export function toToolDescription(declaration: CardDeclaration): ToolDescription {
	const fillableShape: Record<string, z.ZodOptional<z.ZodType<string>>> = {};
	for (const field of declaration.fields) {
		if (field.secret) continue;
		fillableShape[field.fieldId] = field.valueSchema.meta({ title: field.label }).optional();
	}
	const inputSchema: JsonSchemaObject = z.toJSONSchema(z.strictObject(fillableShape), {
		unrepresentable: 'throw',
	});
	return {
		name: declaration.cardKind,
		description: declaration.description,
		inputSchema,
	};
}
