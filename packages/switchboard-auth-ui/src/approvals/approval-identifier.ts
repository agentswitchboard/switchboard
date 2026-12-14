import { formatShortId } from '../admin/format-short-id';

const rawUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isRawUuid(value: string): boolean {
	return rawUuidPattern.test(value.trim());
}

export function formatDisplayIdentifier(value: string): string {
	return isRawUuid(value) ? formatShortId(value) : value;
}
