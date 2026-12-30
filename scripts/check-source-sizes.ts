/// <reference lib="es2024" />
/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';

const limits = { filesInSrc: 8, filesInSubfolder: 16 };
const skipped =
	/(^|\/)(generated|__generated__|vendor|vendors|target|node_modules|dist|build|test-fixtures)\/|^(docs|tmp|\.agents|\.claude|review)\//u;

interface FolderSize {
	readonly limit: number;
	readonly size: number;
}

function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		stdio: 'pipe',
		maxBuffer: 64 * 1024 * 1024,
	});
}

function measure(root: string, revision?: string): Map<string, FolderSize> {
	// Listing paths also counts empty files and tracked files that now match ignore rules.
	const sources = ['--', '*.ts', '*.tsx'];
	const paths =
		revision === undefined
			? git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', ...sources)
			: git(root, 'ls-tree', '-r', '--name-only', '-z', revision);
	const folders = new Map<string, FolderSize>();
	for (const path of new Set(paths.split('\0'))) {
		if (!/\.tsx?$/u.test(path) || skipped.test(path) || !/(^|\/)(src|tests)\//u.test(path))
			continue;
		const inTests = path.startsWith('tests/') || path.includes('/tests/');
		if (!inTests && /\.(?:test|spec)\.tsx?$/u.test(posix.basename(path))) continue;
		if (revision === undefined && !existsSync(join(root, path))) continue;

		const directory = posix.dirname(path);
		const srcRoot = posix.basename(directory) === 'src' && !inTests;
		folders.set(directory, {
			limit: srcRoot ? limits.filesInSrc : limits.filesInSubfolder,
			size: (folders.get(directory)?.size ?? 0) + 1,
		});
	}
	return folders;
}

function main(args: readonly string[]): number {
	if (args.length > 1 || args[0]?.startsWith('-') || args[0] === '') {
		process.stderr.write('Usage: node scripts/check-source-sizes.ts [base-rev]\n');
		return 2;
	}
	try {
		const root = git(process.cwd(), 'rev-parse', '--show-toplevel').replace(/\r?\n$/u, '');
		const base = args[0] ?? git(root, 'merge-base', 'origin/main', 'HEAD').trim();
		if (args[0]) git(root, 'cat-file', '-e', `${base}^{commit}`);
		const before = measure(root, base);
		const now = measure(root);
		let failed = false;
		for (const [name, { size, limit }] of [...now].toSorted(([left], [right]) =>
			left < right ? -1 : 1,
		)) {
			const earlier = before.get(name)?.size ?? 0;
			if (size <= limit || size <= earlier) continue;
			failed = true;
			process.stderr.write(
				`error: ${name} has ${size} files, before ${earlier}, limit ${limit}. Move code to its own folder or package.\n`,
			);
		}
		if (failed) return 1;
		process.stdout.write(`Source sizes are fine (${now.size} checked).\n`);
		return 0;
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		return 2;
	}
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
