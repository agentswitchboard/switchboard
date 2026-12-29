export function formatSessionMode(mode: string): string {
	if (mode === 'bypassPermissions') return 'Full access (bypass permissions)';
	if (mode === 'yolo' || mode === 'fullAccess' || mode === 'dangerouslySkipPermissions')
		return 'Full access (YOLO — no per-command prompts)';
	return mode === 'auto' ? 'Auto' : mode;
}
