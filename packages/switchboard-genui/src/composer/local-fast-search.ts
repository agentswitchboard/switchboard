export type LocalComposerIntent = 'show-approvals' | 'propose-workspace' | 'clarify-machines';

export function matchPromptToLocalIntent(prompt: string): LocalComposerIntent {
	const normalized = prompt.trim().toLowerCase();
	if (normalized.includes('workspace') || normalized.includes('create')) {
		return 'propose-workspace';
	}
	if (
		normalized.includes('mac') ||
		normalized.includes('machine') ||
		normalized.includes('connect') ||
		normalized.includes('revoke') ||
		normalized.includes('topology')
	) {
		return 'clarify-machines';
	}
	return 'show-approvals';
}
