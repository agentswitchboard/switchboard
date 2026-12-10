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
	/** Must be expressible in JSON Schema (no transforms, no refinements): see `toToolDescription`. */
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
