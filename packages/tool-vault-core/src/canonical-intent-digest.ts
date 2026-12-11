import { encodeUtf8, sha256Hex } from '#tool-vault-core/vault-byte-encoding';

/**
 * E6 `intent_digest` (spec E6, D13): SHA-256 over the canonical JSON of the exact invocation
 * Central approved. Vault recomputes it from the armed payload before dispatch and refuses any
 * difference, so an altered tool, argument, host or account generation never leaves Vault.
 *
 * Canonical JSON: object keys sorted by UTF-16 code unit order at every depth, no whitespace,
 * strings and finite numbers in `JSON.stringify` form. `undefined`, functions, non-finite
 * numbers and non-plain objects are refused rather than silently dropped.
 */
export type CanonicalJsonValue =
	| null
	| boolean
	| number
	| string
	| readonly CanonicalJsonValue[]
	| { readonly [key: string]: CanonicalJsonValue };

export type McpBackendKind = 'remote_mcp' | 'saas_api';

export interface CanonicalIntent {
	readonly workspaceId: string;
	readonly attachmentId: string;
	/** `null` for no-auth connectors. */
	readonly accountId: string | null;
	readonly accountGeneration: number;
	readonly connectorUrl: string;
	readonly toolName: string;
	readonly canonicalArguments: CanonicalJsonValue;
	readonly backendKind: McpBackendKind;
}

export class CanonicalJsonError extends Error {
	override readonly name = 'CanonicalJsonError';
}

function isPlainRecord(value: object): value is { readonly [key: string]: CanonicalJsonValue } {
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/** Deterministic canonical JSON text for one JSON value. */
export function serializeCanonicalJson(value: CanonicalJsonValue): string {
	if (value === null || typeof value === 'boolean' || typeof value === 'string') {
		return JSON.stringify(value);
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new CanonicalJsonError('canonical JSON refuses non-finite numbers');
		}
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map((entry: CanonicalJsonValue) => serializeCanonicalJson(entry)).join(',')}]`;
	}
	if (typeof value !== 'object' || !isPlainRecord(value)) {
		throw new CanonicalJsonError(
			'canonical JSON accepts only plain objects, arrays and primitives',
		);
	}
	const keys = Object.keys(value).toSorted((left, right) =>
		left < right ? -1 : left > right ? 1 : 0,
	);
	const members = keys.map((key) => {
		const member = value[key];
		if (member === undefined) {
			throw new CanonicalJsonError(`canonical JSON refuses undefined at ${key}`);
		}
		return `${JSON.stringify(key)}:${serializeCanonicalJson(member)}`;
	});
	return `{${members.join(',')}}`;
}

/** Canonical JSON of the eight committed invocation fields, in canonical key order. */
export function serializeCanonicalIntent(intent: CanonicalIntent): string {
	return serializeCanonicalJson({
		workspaceId: intent.workspaceId,
		attachmentId: intent.attachmentId,
		accountId: intent.accountId,
		accountGeneration: intent.accountGeneration,
		connectorUrl: intent.connectorUrl,
		toolName: intent.toolName,
		canonicalArguments: intent.canonicalArguments,
		backendKind: intent.backendKind,
	});
}

/** Lowercase hex SHA-256 of {@link serializeCanonicalIntent}. */
export async function computeCanonicalIntentDigest(intent: CanonicalIntent): Promise<string> {
	return await sha256Hex(encodeUtf8(serializeCanonicalIntent(intent)));
}
