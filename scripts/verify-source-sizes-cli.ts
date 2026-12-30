/// <reference types="node" />
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./check-source-sizes.ts', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'source-sizes-'));
const env = {
	PATH: process.env.PATH,
	HOME: root,
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_CEILING_DIRECTORIES: dirname(root),
};

function git(...args: string[]): string {
	return execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
}

function addFile(path: string, contents: string = ''): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), contents);
}

function addSources(folder: string, count: number): void {
	for (let index = 1; index <= count; index++) addFile(`${folder}/file-${index}.ts`);
}

function commitFixture(message: string): string {
	git(
		'-c',
		'user.name=Fixture',
		'-c',
		'user.email=fixture@example.invalid',
		'commit',
		'--no-gpg-sign',
		'-qm',
		message,
	);
	return git('rev-parse', 'HEAD');
}

function check(status: 0 | 1 | 2, ...args: string[]): string {
	const result = spawnSync(process.execPath, [checker, ...args], {
		cwd: root,
		env,
		encoding: 'utf8',
	});
	if (result.error) throw result.error;
	assert.equal(result.status, status, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
	if (status === 0) {
		assert.equal(result.stderr, '');
		assert.equal(result.stdout, 'Source sizes are fine (4 checked).\n');
	} else {
		assert.equal(result.stdout, '');
		assert.ok(result.stderr.length > 0);
	}
	return result.stderr;
}

try {
	check(2);
	git('init', '--quiet');
	addSources('pkg/src', 7);
	addSources('pkg/src/widgets', 16);
	addSources('tests/src', 16);
	addSources('legacy/src', 10);
	addFile('pkg/src/tracked.tsx');
	git('add', '.');
	addFile('.gitignore', '*.ignored.ts\ntracked.tsx\n');
	git('add', '.gitignore');
	const base = commitFixture('base');

	// Missing default base and invalid explicit revisions must never yield a clean check.
	check(2);
	check(2, 'unknown-revision');
	assert.match(check(2, '--help'), /Usage/u);
	assert.match(check(2, base, base), /Usage/u);
	git('update-ref', 'refs/remotes/origin/main', base);

	// At the limits, empty files and tracked files matching an ignore rule count.
	addFile('pkg/src/new.ignored.ts');
	addFile('pkg/src/colocated.unit.test.ts');
	addFile('pkg/src/colocated.spec.tsx');
	addFile('pkg/src/other.js');
	addFile('pkg/src/generated/index.ts');
	addFile('vendor/pkg/src/index.ts');
	addFile('docs/demo/src/index.ts');
	check(0, base);

	addFile('pkg/src/new.tsx');
	assert.match(check(1), /error: pkg\/src has 9 files, before 8, limit 8\./u);
	unlinkSync(join(root, 'pkg/src/new.tsx'));

	addFile('pkg/src/widgets/more.ts');
	addFile('tests/src/extra.test.tsx');
	const errors = check(1, base).trimEnd().split('\n');
	assert.equal(errors.length, 2);
	assert.match(errors[0] ?? '', /error: pkg\/src\/widgets has 17 files, before 16, limit 16\./u);
	assert.match(errors[1] ?? '', /error: tests\/src has 17 files, before 16, limit 16\./u);
	unlinkSync(join(root, 'pkg/src/widgets/more.ts'));
	unlinkSync(join(root, 'tests/src/extra.test.tsx'));

	addFile('legacy/src/added.ts');
	git('add', 'legacy/src/added.ts');
	assert.match(check(1, base), /legacy\/src has 11 files, before 10, limit 8/u);
	unlinkSync(join(root, 'legacy/src/file-1.ts'));
	check(0);
	unlinkSync(join(root, 'legacy/src/file-2.ts'));
	check(0, base);

	addSources('apps/new/src', 9);
	assert.match(check(1, base), /apps\/new\/src has 9 files, before 0, limit 8/u);
	git('add', 'apps/new/src');
	commitFixture('new folder over the limit');
	assert.match(check(1), /apps\/new\/src has 9 files, before 0, limit 8/u);
	process.stdout.write('Source sizes CLI checks passed.\n');
} finally {
	rmSync(root, { recursive: true, force: true });
}
