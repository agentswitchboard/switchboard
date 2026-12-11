import { toToolDescription, type CardDeclaration, type ToolDescription } from './card-declaration';

/**
 * Every agent-fillable card kind, each held once (M7). Immutable: `withDeclaration` returns a new
 * registry, so a test-only card kind never leaks into the shared one.
 */
export interface CardDeclarationRegistry {
	/** The declaration of that card kind, or null when no such kind is registered. */
	readonly get: (cardKind: string) => CardDeclaration | null;
	readonly list: () => readonly CardDeclaration[];
	/** One WebMCP-shaped tool description per registered card kind, in registration order. */
	readonly toToolDescriptions: () => readonly ToolDescription[];
	readonly withDeclaration: (declaration: CardDeclaration) => CardDeclarationRegistry;
}

function requireUniqueIds(ids: readonly string[], what: string): void {
	const seen = new Set<string>();
	for (const id of ids) {
		if (seen.has(id)) throw new Error(`Duplicate ${what} "${id}" in card declarations.`);
		seen.add(id);
	}
}

/**
 * Builds a registry, refusing duplicate card kinds and, within one declaration, duplicate field or
 * action ids: a declaration that names a field twice would leave the agent two different limits.
 */
export function createCardDeclarationRegistry(
	declarations: readonly CardDeclaration[],
): CardDeclarationRegistry {
	requireUniqueIds(
		declarations.map((declaration) => declaration.cardKind),
		'card kind',
	);
	for (const declaration of declarations) {
		requireUniqueIds(
			declaration.fields.map((field) => field.fieldId),
			`field id in ${declaration.cardKind}`,
		);
		requireUniqueIds(
			declaration.actions.map((action) => action.actionId),
			`action id in ${declaration.cardKind}`,
		);
	}
	const byKind = new Map(declarations.map((declaration) => [declaration.cardKind, declaration]));
	const ordered: readonly CardDeclaration[] = [...declarations];
	return {
		get: (cardKind): CardDeclaration | null => byKind.get(cardKind) ?? null,
		list: (): readonly CardDeclaration[] => ordered,
		toToolDescriptions: (): readonly ToolDescription[] => ordered.map(toToolDescription),
		withDeclaration: (declaration): CardDeclarationRegistry =>
			createCardDeclarationRegistry([...ordered, declaration]),
	};
}
