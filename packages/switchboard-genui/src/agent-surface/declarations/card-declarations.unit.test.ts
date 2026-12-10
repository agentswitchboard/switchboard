import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	createCardDeclarationRegistry,
	defineCardDeclaration,
	toToolDescription,
	type CardDeclaration,
} from './index';

z.config({ jitless: true });

const ticketDeclaration = defineCardDeclaration({
	cardKind: 'testOnlyTicket',
	title: 'Test ticket',
	description: 'Files a test-only ticket with a title and an access token.',
	fields: [
		{ fieldId: 'title', label: 'Title', valueSchema: z.string().min(3).max(20), secret: false },
		{ fieldId: 'apiToken', label: 'Access token', valueSchema: z.string().max(64), secret: true },
	],
	actions: [{ actionId: 'file', label: 'File ticket', effect: 'commit', destructive: false }],
});

function declarationWithField(valueSchema: z.ZodType<string>): CardDeclaration {
	return {
		cardKind: 'testOnlyUnrepresentable',
		title: 'Test unrepresentable',
		description: 'Holds a field whose limits JSON Schema cannot express.',
		fields: [{ fieldId: 'code', label: 'Code', valueSchema, secret: false }],
		actions: [],
	};
}

describe('createCardDeclarationRegistry refuses ambiguous declarations (M7)', () => {
	it('throws, naming the kind, when two declarations share a card kind', () => {
		// Arrange
		const sameKindAgain: CardDeclaration = { ...ticketDeclaration, title: 'Another ticket' };

		// Act + Assert
		expect(() => createCardDeclarationRegistry([ticketDeclaration, sameKindAgain])).toThrow(
			'Duplicate card kind "testOnlyTicket"',
		);
	});

	it('throws, naming the field, when one declaration names a field twice', () => {
		// Arrange
		const fieldTwice: CardDeclaration = {
			...ticketDeclaration,
			fields: [
				{ fieldId: 'title', label: 'Title', valueSchema: z.string().max(20), secret: false },
				{ fieldId: 'title', label: 'Title again', valueSchema: z.string().max(200), secret: false },
			],
		};

		// Act + Assert
		expect(() => createCardDeclarationRegistry([fieldTwice])).toThrow(
			'Duplicate field id in testOnlyTicket "title"',
		);
	});

	it('throws when a test-only kind is added under a kind the registry already holds', () => {
		// Arrange
		const registry = createCardDeclarationRegistry([ticketDeclaration]);

		// Act + Assert
		expect(() => registry.withDeclaration(ticketDeclaration)).toThrow(
			'Duplicate card kind "testOnlyTicket"',
		);
		expect(registry.list()).toEqual([ticketDeclaration]);
	});
});

describe('toToolDescription (R10, D13)', () => {
	it('leaves secret fields out and refuses any key it does not name', () => {
		// Act
		const tool = toToolDescription(ticketDeclaration);

		// Assert
		expect(tool.name).toBe('testOnlyTicket');
		expect(tool.description).toBe(ticketDeclaration.description);
		expect(tool.inputSchema['type']).toBe('object');
		expect(tool.inputSchema['additionalProperties']).toBe(false);
		expect(tool.inputSchema['properties']).toEqual({
			title: { type: 'string', minLength: 3, maxLength: 20, title: 'Title' },
		});
	});

	it.each([
		{ label: 'a transform', valueSchema: z.string().transform((value) => value.toUpperCase()) },
		{
			label: 'a custom check',
			valueSchema: z.custom<string>((value) => typeof value === 'string' && value.length > 0),
		},
	])('throws instead of emitting a looser schema when a field holds $label', ({ valueSchema }) => {
		// Arrange
		const declaration = declarationWithField(valueSchema);

		// Act + Assert
		expect(() => toToolDescription(declaration)).toThrow();
	});
});
