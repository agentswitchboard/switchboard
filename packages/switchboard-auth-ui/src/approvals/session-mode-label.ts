export function formatSessionMode(mode: string): string {
	if (mode === 'bypassPermissions') return 'Full access (bypass permissions)';
	return mode === 'auto' ? 'Auto' : mode;
}
