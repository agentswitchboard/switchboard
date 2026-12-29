import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

// These files are inputs to the publishing and documentation audits in Validation.
const auditedFiles = new Set([
	'LICENSE',
	'CLA.md',
	'CONTRIBUTING.md',
	'THIRD_PARTY_NOTICES.md',
	'AGENTS.md',
	'CLAUDE.md',
	'README.md',
	'docs/README.md',
]);

export function isPureDocPath(path: string): boolean {
	if (
		auditedFiles.has(path) ||
		path.split('/').some((part) => !part || part === '..' || part === '.')
	)
		return false;
	if (/^[^/]+\.md$/iu.test(path)) return true;
	return (
		path.startsWith('docs/') &&
		!/^docs\/(?:architecture|getting-started|reference|subsystems)\//u.test(path) &&
		/\.(?:md|txt|html|svg|png|jpe?g|webp)$/iu.test(path)
	);
}

export function evaluateCiPlan(
	eventName: string,
	changedPaths: readonly string[],
): { readonly docsOnly: boolean } {
	return {
		docsOnly:
			eventName === 'pull_request' && changedPaths.length > 0 && changedPaths.every(isPureDocPath),
	};
}

type RunGit = (args: readonly string[]) => string;

function gitPaths(output: string): readonly string[] {
	if (!output) return [];
	if (!output.endsWith('\0')) throw new Error('Incomplete Git path list');
	return output.slice(0, -1).split('\0');
}

function hasCliResidue(git: RunGit, head: string, paths: readonly string[]): boolean {
	// Keep the exemptions in sync with audit-optique-cli-boundaries.ts.
	const markdown = paths.filter(
		(path) => /\.mdx?$/iu.test(path) && !/^docs\/(?:archive|superpowers\/plans)\//u.test(path),
	);
	if (markdown.length === 0) return false;
	// Read blobs from the event head, excluding deletions and treating paths literally.
	const present = gitPaths(
		git(['--literal-pathspecs', 'ls-tree', '-z', '--name-only', head, '--', ...markdown]),
	);
	return present.some((path) => /\bcmd-ts\b/u.test(git(['cat-file', 'blob', `${head}:${path}`])));
}

export function selectCiPlan(
	env: NodeJS.ProcessEnv,
	git: RunGit,
	append: (path: string, line: string) => void,
): void {
	const {
		CI_EVENT_NAME: event,
		CI_DIFF_BASE: base,
		CI_DIFF_HEAD: head,
		GITHUB_OUTPUT: output,
	} = env;
	if (!output?.trim()) throw new Error('Missing GITHUB_OUTPUT');
	if (event !== 'pull_request' && event !== 'push' && event !== 'merge_group')
		throw new Error('Invalid CI_EVENT_NAME');

	let docsOnly = false;
	if (event === 'pull_request') {
		const sha = /^[a-f0-9]{40}$/iu;
		if (!base || !sha.test(base) || !head || !sha.test(head))
			throw new Error('Expected full CI_DIFF_BASE and CI_DIFF_HEAD commit IDs');
		const paths = gitPaths(
			git(['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`, '--']),
		);
		docsOnly = evaluateCiPlan(event, paths).docsOnly && !hasCliResidue(git, head, paths);
	}
	append(output, `docs_only=${docsOnly}\n`);
}

if (import.meta.main) {
	selectCiPlan(
		process.env,
		(args: readonly string[]): string =>
			execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }),
		appendFileSync,
	);
}
