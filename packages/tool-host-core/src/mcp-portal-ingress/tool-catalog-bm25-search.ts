import type { PortalToolDescriptor } from '#tool-host-core/mcp-portal-ingress/vault-dispatch-port';

/**
 * Okapi BM25 over a workspace's exposed tools (name and description), so `?tools=indirect`
 * callers find tools without loading the whole catalog into context. The ranking is
 * deterministic: equal scores keep catalog order. Tools with no matching term are not returned.
 */
const bm25TermSaturation = 1.2;
const bm25LengthNormalization = 0.75;

export const maxToolSearchResults = 20;

/** Lower-cased word tokens; `linear__create_issue` yields `linear`, `create`, `issue`. */
export function tokenizeToolText(text: string): readonly string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((token) => token.length > 0);
}

interface IndexedTool {
	readonly tool: PortalToolDescriptor;
	readonly catalogIndex: number;
	readonly termCounts: ReadonlyMap<string, number>;
	readonly length: number;
}

function indexTool(tool: PortalToolDescriptor, catalogIndex: number): IndexedTool {
	const tokens = tokenizeToolText(`${tool.name} ${tool.description}`);
	const termCounts = new Map<string, number>();
	for (const token of tokens) {
		termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
	}
	return { tool, catalogIndex, termCounts, length: tokens.length };
}

export interface ToolSearchHit {
	readonly tool: PortalToolDescriptor;
	readonly score: number;
}

/** The best `limit` tools for `query`, highest score first. */
export function searchToolCatalog(
	tools: readonly PortalToolDescriptor[],
	query: string,
	limit: number,
): readonly ToolSearchHit[] {
	const queryTerms = [...new Set(tokenizeToolText(query))];
	if (queryTerms.length === 0 || tools.length === 0) {
		return [];
	}
	const indexed = tools.map((tool, catalogIndex) => indexTool(tool, catalogIndex));
	const averageLength = indexed.reduce((total, entry) => total + entry.length, 0) / indexed.length;
	const documentFrequency = new Map<string, number>();
	for (const term of queryTerms) {
		documentFrequency.set(term, indexed.filter((entry) => entry.termCounts.has(term)).length);
	}
	const scored = indexed.map((entry) => {
		let score = 0;
		for (const term of queryTerms) {
			const frequency = entry.termCounts.get(term) ?? 0;
			if (frequency === 0) continue;
			const containing = documentFrequency.get(term) ?? 0;
			const inverseFrequency = Math.log(
				1 + (indexed.length - containing + 0.5) / (containing + 0.5),
			);
			const lengthRatio = averageLength === 0 ? 1 : entry.length / averageLength;
			score +=
				(inverseFrequency * (frequency * (bm25TermSaturation + 1))) /
				(frequency +
					bm25TermSaturation *
						(1 - bm25LengthNormalization + bm25LengthNormalization * lengthRatio));
		}
		return { entry, score };
	});
	return scored
		.filter((candidate) => candidate.score > 0)
		.toSorted(
			(left, right) =>
				right.score - left.score || left.entry.catalogIndex - right.entry.catalogIndex,
		)
		.slice(0, Math.max(0, Math.min(limit, maxToolSearchResults)))
		.map((candidate) => ({ tool: candidate.entry.tool, score: candidate.score }));
}
