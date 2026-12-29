import { describe, expect, it, vi } from 'vitest';

import { evaluateCiPlan, isPureDocPath, selectCiPlan } from './select-ci-plan.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const pullRequest = {
	CI_EVENT_NAME: 'pull_request',
	CI_DIFF_BASE: base,
	CI_DIFF_HEAD: head,
	GITHUB_OUTPUT: 'outputs',
};

describe('docs-only eligibility', () => {
	it('accepts only nonempty pull requests made entirely of eligible docs', () => {
		const docs = ['REVIEW.md', 'docs/foo.md', 'docs/wip/image.PNG'];
		expect(evaluateCiPlan('pull_request', docs)).toEqual({ docsOnly: true });
		expect(evaluateCiPlan('pull_request', [...docs, 'packages/app.ts'])).toEqual({
			docsOnly: false,
		});
		expect(evaluateCiPlan('pull_request', [])).toEqual({ docsOnly: false });
		expect(evaluateCiPlan('merge_group', docs)).toEqual({ docsOnly: false });
		expect(evaluateCiPlan('push', docs)).toEqual({ docsOnly: false });
		expect(evaluateCiPlan('workflow_dispatch', docs)).toEqual({ docsOnly: false });
	});

	it.each([
		'RELEASE.md',
		'VERIFICATION.md',
		'AUTOMATIONS.md',
		'notes.MD',
		'docs/a.txt',
		'docs/b.html',
		'docs/sub/c.svg',
		'docs/d.jpg',
		'docs/e.jpeg',
		'docs/f.webp',
	])('allows %s', (path) => {
		expect(isPureDocPath(path)).toBe(true);
	});

	it.each([
		'',
		'..',
		'../docs/foo.md',
		'docs/../foo.md',
		'docs//a.md',
		'docs/',
		'docs/file',
		'docs/a.zip',
		'docs/example.ts',
		'docs/example.json',
		'docs/config.yml',
		'docs/app.JSX',
		'docs/script.sh',
		'docs/db.sql',
		'docs/app.toml',
		'docs/a.mdx',
		'other/a.md',
		'guide.html',
		'.claude/skills/foo',
		'.agents/skills/foo',
		'.github/workflows/ci.yml',
		'.github/notes.md',
		'packages/a.md',
		'scripts/a.md',
		'tests/a.md',
		'verification/a.md',
		'LICENSE',
		'CLA.md',
		'CONTRIBUTING.md',
		'THIRD_PARTY_NOTICES.md',
		'AGENTS.md',
		'CLAUDE.md',
		'README.md',
		'docs/README.md',
		'docs/architecture/a.md',
		'docs/getting-started/a.md',
		'docs/reference/a.md',
		'docs/subsystems/a.md',
	])('requires full CI for "%s"', (path) => {
		expect(isPureDocPath(path)).toBe(false);
	});
});

describe('CI plan output', () => {
	it('keeps both paths of a rename and treats spaces and newlines as filename data', () => {
		const git = vi.fn((): string => 'packages/app.ts\0docs/guide é\nnew.md\0');
		const append = vi.fn();
		selectCiPlan(pullRequest, git, append);
		expect(git).toHaveBeenCalledWith([
			'diff',
			'--name-only',
			'--no-renames',
			'-z',
			`${base}...${head}`,
			'--',
		]);
		expect(append).toHaveBeenCalledWith('outputs', 'docs_only=false\n');
	});

	it.each([
		['normal prose', 'true'],
		['contains cmd-ts here', 'false'],
		['prefixcmd-tsx', 'true'],
	])('checks active Markdown from the PR head for CLI residue in "%s"', (contents, expected) => {
		const path = 'docs/specs/guide é\nnew.md';
		const git = vi
			.fn<() => string>()
			.mockReturnValueOnce(`${path}\0`)
			.mockReturnValueOnce(`${path}\0`)
			.mockReturnValueOnce(contents);
		const append = vi.fn();
		selectCiPlan(pullRequest, git, append);
		expect(git).toHaveBeenLastCalledWith(['cat-file', 'blob', `${head}:${path}`]);
		expect(append).toHaveBeenCalledWith('outputs', `docs_only=${expected}\n`);
	});

	it('excludes archived plans and ignores deleted Markdown', () => {
		const git = vi
			.fn<() => string>()
			.mockReturnValueOnce('docs/archive/a.md\0docs/superpowers/plans/b.md\0docs/deleted.md\0')
			.mockReturnValueOnce('');
		const append = vi.fn();
		selectCiPlan(pullRequest, git, append);
		expect(git).toHaveBeenLastCalledWith([
			'--literal-pathspecs',
			'ls-tree',
			'-z',
			'--name-only',
			head,
			'--',
			'docs/deleted.md',
		]);
		expect(append).toHaveBeenCalledWith('outputs', 'docs_only=true\n');
	});

	it.each(['push', 'merge_group'])(
		'writes the full plan without needing a diff on %s',
		(event: string): void => {
			const git = vi.fn();
			const append = vi.fn();
			selectCiPlan({ CI_EVENT_NAME: event, GITHUB_OUTPUT: 'outputs' }, git, append);
			expect(git).not.toHaveBeenCalled();
			expect(append).toHaveBeenCalledWith('outputs', 'docs_only=false\n');
		},
	);

	it.each([
		{ CI_EVENT_NAME: '' },
		{ CI_EVENT_NAME: 'unknown' },
		{ GITHUB_OUTPUT: '' },
		{ CI_DIFF_BASE: '' },
		{ CI_DIFF_HEAD: '' },
		{ CI_DIFF_HEAD: '--help' },
		{ CI_DIFF_BASE: 'main' },
	])('refuses invalid inputs %o before calling git or writing outputs', (invalid) => {
		const git = vi.fn();
		const append = vi.fn();
		expect(() => selectCiPlan({ ...pullRequest, ...invalid }, git, append)).toThrow(
			'CI_EVENT_NAME' in invalid ? 'Invalid CI_EVENT_NAME' : undefined,
		);
		expect(git).not.toHaveBeenCalled();
		expect(append).not.toHaveBeenCalled();
	});

	it('does not emit a decision on git failure', () => {
		const append = vi.fn();
		expect(() =>
			selectCiPlan(
				pullRequest,
				(): never => {
					throw new Error('git failed');
				},
				append,
			),
		).toThrow('git failed');
		expect(append).not.toHaveBeenCalled();
	});
});
