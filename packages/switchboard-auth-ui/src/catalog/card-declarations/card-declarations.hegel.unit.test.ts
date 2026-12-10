import {
	applyAgentFill,
	applyAgentFills,
	cardStringSchema,
	countUnicodeCodePoints,
	defineCardDeclaration,
	TASK_STREAM_FRAME_TYPES,
	toToolDescription,
	type AgentFieldFill,
	type CardDeclaration,
	type DraftFieldMap,
	type DraftFieldValue,
	type FillRejection,
	type FillRejectionReason,
} from '@agent-collaboration/switchboard-genui/card-declarations';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	createWorkspaceDeclaration,
	switchboardCardDeclarationRegistry,
	SwitchboardTaskStreamFrameSchema,
} from './index';

z.config({ jitless: true });

const hegelSettings = {
	testCases: 300,
	seed: 20261210,
	derandomize: true,
	database: hegel.Database.disabled,
};

/** Registered only here: proves a new card kind needs no kind-specific code (R10, V6). */
const testOnlyTicketDeclaration = defineCardDeclaration({
	cardKind: 'testOnlyTicket',
	title: 'Test ticket',
	description: 'Files a test-only ticket with a title, a priority and an access token.',
	fields: [
		{
			fieldId: 'title',
			label: 'Title',
			valueSchema: cardStringSchema({ minLength: 3, maxLength: 20 }),
			secret: false,
		},
		{ fieldId: 'priority', label: 'Priority', valueSchema: z.enum(['low', 'high']), secret: false },
		{
			fieldId: 'apiToken',
			label: 'Access token',
			valueSchema: cardStringSchema({ maxLength: 64 }),
			secret: true,
		},
	],
	actions: [{ actionId: 'file', label: 'File ticket', effect: 'commit', destructive: false }],
});

const registryWithTestKind =
	switchboardCardDeclarationRegistry.withDeclaration(testOnlyTicketDeclaration);
const everyDeclaration = registryWithTestKind.list();

// ---------------------------------------------------------------------------------------------
// An independent JSON Schema reader for the subset `z.toJSONSchema` emits for card fields. Any
// keyword outside that subset throws, so a schema that grew a construct this oracle cannot judge
// fails the test loudly instead of being half-checked. Lengths count code points, as JSON Schema
// specifies.
// ---------------------------------------------------------------------------------------------

const judgedKeywords = new Set([
	'$schema',
	'title',
	'description',
	'type',
	'properties',
	'required',
	'additionalProperties',
	'minLength',
	'maxLength',
	'pattern',
	'enum',
]);

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonSchemaAccepts(schema: Readonly<Record<string, unknown>>, value: unknown): boolean {
	for (const keyword of Object.keys(schema)) {
		if (!judgedKeywords.has(keyword)) throw new Error(`Unjudged JSON Schema keyword "${keyword}"`);
	}
	const type = schema['type'];
	if (type === 'object') {
		if (!isPlainRecord(value)) return false;
		const properties = schema['properties'];
		if (!isPlainRecord(properties)) throw new Error('Object schema without properties');
		const required = schema['required'];
		if (Array.isArray(required)) {
			for (const key of required) {
				if (typeof key !== 'string' || !Object.hasOwn(value, key)) return false;
			}
		}
		for (const [key, child] of Object.entries(value)) {
			if (!Object.hasOwn(properties, key)) {
				if (schema['additionalProperties'] === false) return false;
				continue;
			}
			const childSchema = properties[key];
			if (!isPlainRecord(childSchema)) throw new Error(`Property "${key}" has no schema`);
			if (!jsonSchemaAccepts(childSchema, child)) return false;
		}
		return true;
	}
	if (type === 'string') {
		if (typeof value !== 'string') return false;
		let codePoints = 0;
		for (const _codePoint of value) codePoints += 1;
		const { minLength, maxLength, pattern } = schema;
		const allowed = schema['enum'];
		if (typeof minLength === 'number' && codePoints < minLength) return false;
		if (typeof maxLength === 'number' && codePoints > maxLength) return false;
		if (typeof pattern === 'string' && !new RegExp(pattern, 'u').test(value)) return false;
		if (Array.isArray(allowed) && !allowed.includes(value)) return false;
		return true;
	}
	throw new Error(`Unjudged JSON Schema type ${String(type)}`);
}

// ---------------------------------------------------------------------------------------------
// The rule, written from R10 alone: what a fill must do, field by field.
// ---------------------------------------------------------------------------------------------

function expectedRejection(
	declaration: CardDeclaration,
	draftCardKind: string,
	fill: AgentFieldFill,
): FillRejectionReason | null {
	if (draftCardKind !== declaration.cardKind) return 'wrong-card-kind';
	const field = declaration.fields.find((candidate) => candidate.fieldId === fill.fieldId);
	if (field === undefined) return 'unknown-field';
	if (field.secret) return 'secret-field';
	return field.valueSchema.safeParse(fill.value).success ? null : 'invalid-value';
}

function personFilledDraft(declaration: CardDeclaration): DraftFieldMap {
	return Object.fromEntries(
		declaration.fields.map((field): [string, DraftFieldValue] => [
			field.fieldId,
			{ value: 'before', filledBy: 'person' },
		]),
	);
}

const undeclaredFieldIds = ['undeclared', 'constructor', 'toString', '__proto__', 'Name', ''];

/** Values on and around every declared limit, plus generated text. */
const edgeValues = [
	'',
	' ',
	'\t\n',
	'a',
	'abc',
	'low',
	'high',
	'Low',
	'x'.repeat(20),
	'x'.repeat(21),
	'x'.repeat(64),
	'x'.repeat(65),
	'n'.repeat(120),
	'n'.repeat(121),
	' '.repeat(120),
	'r'.repeat(128),
	'r'.repeat(129),
	'p'.repeat(256),
	'p'.repeat(257),
	'd'.repeat(500),
	'd'.repeat(501),
	// Astral characters: one code point, two UTF-16 units each.
	'😀'.repeat(20),
	'😀'.repeat(21),
	'😀'.repeat(60),
	'😀'.repeat(61),
	'😀'.repeat(120),
	'😀'.repeat(121),
	'😀'.repeat(128),
	'😀'.repeat(129),
	'😀'.repeat(256),
	'😀'.repeat(257),
	'😀'.repeat(500),
	'😀'.repeat(501),
];

/** Text across all of Unicode, astral characters included. */
const unicodeTextGenerator = generators.text({ maxSize: 130 });

function fillGenerator(
	declaration: CardDeclaration,
	textGenerator: generators.Generator<string>,
): generators.Generator<AgentFieldFill> {
	return generators.record({
		fieldId: generators.oneOf(
			generators.sampledFrom(declaration.fields.map((field) => field.fieldId)),
			generators.sampledFrom(undeclaredFieldIds),
		),
		value: generators.oneOf(generators.sampledFrom(edgeValues), textGenerator),
	});
}

describe('V6: agent fills apply only declared, non-secret, valid values (R10)', () => {
	it('changes the draft only by declared, non-secret, valid fills and rejects every other fill with its reason, for every card kind including a test-only one', () => {
		// Reach: counted after the assertions, so a generator that stops producing a case fails here.
		const casesByCardKind = new Map<string, number>();
		let appliedFills = 0;
		const rejectionsByReason = new Map<FillRejectionReason, number>();
		hegel.test((tc) => {
			// Arrange
			const declaration = tc.draw(generators.sampledFrom(everyDeclaration));
			const draftCardKind = tc.draw(
				generators.oneOf(
					generators.just(declaration.cardKind),
					generators.sampledFrom(everyDeclaration.map((candidate) => candidate.cardKind)),
				),
			);
			const fills = tc.draw(
				generators.arrays(fillGenerator(declaration, unicodeTextGenerator), { maxSize: 8 }),
			);
			const before = personFilledDraft(declaration);

			// Act
			const applied = applyAgentFills(
				declaration,
				{ cardKind: draftCardKind, fields: before },
				fills,
			);

			// Assert: fold the rule over the same fills and compare field by field.
			let expectedFields: DraftFieldMap = before;
			const expectedRejections: FillRejection[] = [];
			const expectedApplied: string[] = [];
			for (const fill of fills) {
				const reason = expectedRejection(declaration, draftCardKind, fill);
				if (reason === null) {
					expectedFields = {
						...expectedFields,
						[fill.fieldId]: { value: fill.value, filledBy: 'agent' },
					};
					if (!expectedApplied.includes(fill.fieldId)) expectedApplied.push(fill.fieldId);
				} else {
					expectedRejections.push({ fieldId: fill.fieldId, reason });
				}
			}
			expect(applied.nextFields).toEqual(expectedFields);
			expect(applied.rejections).toEqual(expectedRejections);
			expect(applied.appliedFieldIds).toEqual(expectedApplied);
			// No fill ever adds a key the declaration does not name.
			for (const key of Object.keys(applied.nextFields)) {
				expect(declaration.fields.some((field) => field.fieldId === key)).toBe(true);
			}
			casesByCardKind.set(
				declaration.cardKind,
				(casesByCardKind.get(declaration.cardKind) ?? 0) + 1,
			);
			appliedFills += fills.length - expectedRejections.length;
			for (const { reason } of expectedRejections) {
				rejectionsByReason.set(reason, (rejectionsByReason.get(reason) ?? 0) + 1);
			}
		}, hegelSettings);

		for (const declaration of everyDeclaration) {
			expect(casesByCardKind.get(declaration.cardKind) ?? 0, declaration.cardKind).toBeGreaterThan(
				0,
			);
		}
		expect(appliedFills).toBeGreaterThan(0);
		const everyReason: readonly FillRejectionReason[] = [
			'unknown-field',
			'secret-field',
			'invalid-value',
			'wrong-card-kind',
		];
		for (const reason of everyReason) {
			expect(rejectionsByReason.get(reason) ?? 0, reason).toBeGreaterThan(0);
		}
	});

	it('rejects a 121-character workspace name as invalid-value and keeps the field as it was', () => {
		// Arrange
		const before: DraftFieldMap = { name: { value: 'Research', filledBy: 'agent' } };
		const draft = { cardKind: 'createWorkspace', fields: before };

		// Act
		const overLimit = applyAgentFill(createWorkspaceDeclaration, draft, {
			fieldId: 'name',
			value: 'n'.repeat(121),
		});
		const atLimit = applyAgentFill(createWorkspaceDeclaration, draft, {
			fieldId: 'name',
			value: 'n'.repeat(120),
		});

		// Assert
		expect(overLimit.result).toEqual({
			kind: 'rejected',
			fieldId: 'name',
			reason: 'invalid-value',
		});
		expect(overLimit.nextFields).toBe(before);
		expect(atLimit.result).toEqual({ kind: 'applied', fieldIds: ['name'] });
	});

	it('counts a workspace name in code points in both the tool schema and the fill: 61 emoji fit, 121 do not', () => {
		// Arrange: 61 emoji are 61 code points but 122 UTF-16 units.
		const before: DraftFieldMap = { name: { value: 'Research', filledBy: 'agent' } };
		const draft = { cardKind: 'createWorkspace', fields: before };
		const { inputSchema } = toToolDescription(createWorkspaceDeclaration);
		const sixtyOneEmoji = '😀'.repeat(61);
		const oneHundredTwentyOneEmoji = '😀'.repeat(121);

		// Act
		const fitting = applyAgentFill(createWorkspaceDeclaration, draft, {
			fieldId: 'name',
			value: sixtyOneEmoji,
		});
		const overLimit = applyAgentFill(createWorkspaceDeclaration, draft, {
			fieldId: 'name',
			value: oneHundredTwentyOneEmoji,
		});

		// Assert
		expect(jsonSchemaAccepts(inputSchema, { name: sixtyOneEmoji })).toBe(true);
		expect(fitting.result).toEqual({ kind: 'applied', fieldIds: ['name'] });
		expect(jsonSchemaAccepts(inputSchema, { name: oneHundredTwentyOneEmoji })).toBe(false);
		expect(overLimit.result).toEqual({
			kind: 'rejected',
			fieldId: 'name',
			reason: 'invalid-value',
		});
		expect(overLimit.nextFields).toBe(before);
	});

	it('fills a test-only card kind through the same registry and functions, refusing its secret field', () => {
		// Arrange
		const draft = { cardKind: 'testOnlyTicket', fields: {} };

		// Act
		const applied = applyAgentFills(testOnlyTicketDeclaration, draft, [
			{ fieldId: 'title', value: 'Flaky build' },
			{ fieldId: 'priority', value: 'high' },
			{ fieldId: 'apiToken', value: 'tok_123' },
		]);

		// Assert
		expect(switchboardCardDeclarationRegistry.get('testOnlyTicket')).toBeNull();
		expect(registryWithTestKind.get('testOnlyTicket')).toBe(testOnlyTicketDeclaration);
		expect(applied.nextFields).toEqual({
			title: { value: 'Flaky build', filledBy: 'agent' },
			priority: { value: 'high', filledBy: 'agent' },
		});
		expect(applied.rejections).toEqual([{ fieldId: 'apiToken', reason: 'secret-field' }]);
	});
});

describe('V6: toToolDescription keeps every field and limit (R10, D13)', () => {
	it('gives each registered declaration a tool name, a one-sentence description and exactly its non-secret fields', () => {
		for (const declaration of everyDeclaration) {
			// Act
			const tool = toToolDescription(declaration);

			// Assert
			expect(tool.name).toBe(declaration.cardKind);
			expect(tool.name).toMatch(/^[A-Za-z][\w-]{0,63}$/u);
			expect(tool.description).toBe(declaration.description);
			expect(tool.description).toMatch(/^[A-Z][^.!?]*[.!?]$/u);
			const { properties } = tool.inputSchema;
			if (!isPlainRecord(properties)) throw new Error(`${tool.name} has no properties`);
			expect(Object.keys(properties).toSorted()).toEqual(
				declaration.fields
					.filter((field) => !field.secret)
					.map((field) => field.fieldId)
					.toSorted(),
			);
			expect(tool.inputSchema['additionalProperties']).toBe(false);
		}
		expect(registryWithTestKind.toToolDescriptions().map((tool) => tool.name)).toEqual(
			everyDeclaration.map((declaration) => declaration.cardKind),
		);
	});

	it('emits a JSON Schema that accepts exactly the fills the declaration applies, on the same generated fills across all of Unicode', () => {
		let schemaAccepted = 0;
		let schemaRejected = 0;
		// Values whose UTF-16 length differs from their code-point count (astral characters).
		let nonBmpAccepted = 0;
		let nonBmpRejected = 0;
		hegel.test((tc) => {
			// Arrange
			const declaration = tc.draw(generators.sampledFrom(everyDeclaration));
			const fills = tc.draw(
				generators.arrays(fillGenerator(declaration, unicodeTextGenerator), {
					minSize: 1,
					maxSize: 6,
				}),
			);
			const { inputSchema } = toToolDescription(declaration);
			const draft = { cardKind: declaration.cardKind, fields: personFilledDraft(declaration) };

			// Act + Assert: one fill at a time.
			for (const fill of fills) {
				const appliedByDeclaration =
					applyAgentFill(declaration, draft, fill).result.kind === 'applied';
				expect(jsonSchemaAccepts(inputSchema, { [fill.fieldId]: fill.value }), fill.fieldId).toBe(
					appliedByDeclaration,
				);
				const nonBmp = fill.value.length !== countUnicodeCodePoints(fill.value);
				if (appliedByDeclaration) {
					schemaAccepted += 1;
					if (nonBmp) nonBmpAccepted += 1;
				} else {
					schemaRejected += 1;
					if (nonBmp) nonBmpRejected += 1;
				}
			}
			// And the whole input object (a later fill of a field replaces an earlier one).
			const input = Object.fromEntries(fills.map((fill) => [fill.fieldId, fill.value]));
			const everyEntryApplies = Object.entries(input).every(
				([fieldId, value]) =>
					applyAgentFill(declaration, draft, { fieldId, value }).result.kind === 'applied',
			);
			expect(jsonSchemaAccepts(inputSchema, input)).toBe(everyEntryApplies);
		}, hegelSettings);

		expect(schemaAccepted).toBeGreaterThan(0);
		expect(schemaRejected).toBeGreaterThan(0);
		expect(nonBmpAccepted).toBeGreaterThan(0);
		expect(nonBmpRejected).toBeGreaterThan(0);
	});
});

describe('V5: the answer frame union has no commit variant (R9)', () => {
	it('refuses any frame whose type is not one of the declared frame types, such as commit', () => {
		// A real fill frame parses, so the refusals below are about the type, not the schema.
		expect(
			SwitchboardTaskStreamFrameSchema.safeParse({
				type: 'fill',
				fieldId: 'name',
				value: 'Research',
			}).success,
		).toBe(true);
		// Pinned: the commit frame the model might try to send.
		expect(
			SwitchboardTaskStreamFrameSchema.safeParse({
				type: 'commit',
				cardKind: 'createWorkspace',
				actionId: 'create',
			}).success,
		).toBe(false);

		const declaredFrameTypes: ReadonlySet<string> = new Set(TASK_STREAM_FRAME_TYPES);
		const undeclaredFrameType = generators.oneOf(
			generators.sampledFrom(['commit', 'Commit', 'execute', 'submit', 'press', 'run-action']),
			generators.text({ maxSize: 40 }).filter((candidate) => !declaredFrameTypes.has(candidate)),
		);
		let testedNonDeclared = 0;
		hegel.test((tc) => {
			// Arrange
			const frame = {
				type: tc.draw(undeclaredFrameType),
				cardKind: tc.draw(
					generators.oneOf(
						generators.sampledFrom(['createWorkspace', 'removePasskey', 'approvalDecision']),
						generators.text({ minSize: 1, maxSize: 60 }),
					),
				),
				actionId: tc.draw(
					generators.oneOf(
						generators.sampledFrom(['create', 'remove', 'approve', 'decline']),
						generators.text({ minSize: 1, maxSize: 60 }),
					),
				),
			};

			// Act
			const parsed = SwitchboardTaskStreamFrameSchema.safeParse(frame);

			// Assert
			expect(declaredFrameTypes.has(frame.type)).toBe(false);
			expect(parsed.success).toBe(false);
			testedNonDeclared += 1;
		}, hegelSettings);

		expect(testedNonDeclared).toBeGreaterThanOrEqual(100);
	});
});
