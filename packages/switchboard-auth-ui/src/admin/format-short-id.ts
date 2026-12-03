/**
 * Truncates long identifiers (such as UUIDv7s, whose leading 8 hex characters are a shared
 * timestamp prefix) to their distinguishing trailing 8 characters (`…xxxxxxxx`).
 */
export function formatShortId(id: string): string {
	const trimmed = id.trim();
	return trimmed.length > 12 ? `…${trimmed.slice(-8)}` : trimmed;
}
