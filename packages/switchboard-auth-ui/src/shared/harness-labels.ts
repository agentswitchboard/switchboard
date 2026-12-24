export const ACCOUNT_HARNESS_KINDS = ['codex', 'claude', 'antigravity', 'grok', 'cursor'] as const;
export type AccountHarnessKind = (typeof ACCOUNT_HARNESS_KINDS)[number];

export const HARNESS_DISPLAY_LABELS: Readonly<Record<AccountHarnessKind, string>> = {
	codex: 'Codex',
	claude: 'Claude Code',
	antigravity: 'Antigravity',
	grok: 'Grok Build',
	cursor: 'Cursor',
};
