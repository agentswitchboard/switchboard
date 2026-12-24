export function formatCountdownMs(ms: number | null): string {
	if (ms === null) return 'Reset time unavailable';
	if (ms <= 0) return 'Resetting now';
	if (ms < 60_000) return '<1m';
	if (ms < 3_600_000) return `${Math.ceil(ms / 60_000)}m`;
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor(ms / 60_000) % 60;
	if (hours < 24) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
	const days = Math.floor(hours / 24);
	return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function describeReset(resetsAtMs: number | null, nowMs: number | undefined): string | null {
	if (resetsAtMs === null) return formatCountdownMs(null);
	if (nowMs === undefined || resetsAtMs <= nowMs) return null;
	return formatCountdownMs(resetsAtMs - nowMs);
}
