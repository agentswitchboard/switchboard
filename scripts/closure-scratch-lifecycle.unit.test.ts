import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withClosureScratch, type ClosureScratchContext } from './closure-scratch-lifecycle.ts';

async function writeFixtureFile(location: string, content: string): Promise<void> {
	await fs.mkdir(path.dirname(location), { recursive: true });
	await fs.writeFile(location, content);
}

async function populateScratch(context: ClosureScratchContext): Promise<void> {
	await writeFixtureFile(path.join(context.evidence, 'report.log'), 'closure report');
	await writeFixtureFile(path.join(context.scratch, 'node_modules/pkg/index.js'), 'export {};');
	await writeFixtureFile(path.join(context.scratch, 'cold-pnpm-store/content/blob'), 'store blob');
}

describe('packed closure scratch lifecycle', () => {
	let baseDir: string;
	beforeEach(async () => {
		baseDir = await fs.mkdtemp(path.join(tmpdir(), 'closure-scratch-lifecycle-test-'));
	});
	afterEach(async () => {
		vi.restoreAllMocks();
		await fs.rm(baseDir, { recursive: true, force: true });
	});

	it('removes scratch including temporary evidence and installs after success', async () => {
		const scratch = await withClosureScratch({ prefix: 'closure-', baseDir }, async (context) => {
			await populateScratch(context);
			expect(context.evidenceInsideScratch).toBe(true);
			return context.scratch;
		});

		await expect(fs.stat(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('removes scratch while keeping external evidence after success', async () => {
		const evidenceDir = path.join(baseDir, 'external-evidence');
		const scratch = await withClosureScratch(
			{ prefix: 'closure-', baseDir, evidenceDir },
			async (context) => {
				await populateScratch(context);
				expect(context.evidenceInsideScratch).toBe(false);
				return context.scratch;
			},
		);

		await expect(fs.stat(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
		expect(await fs.readFile(path.join(evidenceDir, 'report.log'), 'utf8')).toBe('closure report');
	});

	it('preserves internal failure evidence and inputs but removes installs and stores', async () => {
		const failure = new Error('boom');
		let scratch = '';
		await expect(
			withClosureScratch({ prefix: 'closure-', baseDir }, async (context) => {
				scratch = context.scratch;
				await populateScratch(context);
				await writeFixtureFile(path.join(context.evidence, 'failure.log'), 'failure details');
				await fs.writeFile(path.join(scratch, 'package.json'), '{"private":true}');
				await fs.writeFile(path.join(scratch, 'pkg.tgz'), 'packed bytes');
				await fs.writeFile(path.join(scratch, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
				throw failure;
			}),
		).rejects.toBe(failure);

		expect((await fs.stat(scratch)).isDirectory()).toBe(true);
		expect(await fs.readFile(path.join(scratch, 'evidence/failure.log'), 'utf8')).toBe(
			'failure details',
		);
		expect(await fs.readFile(path.join(scratch, 'package.json'), 'utf8')).toBe('{"private":true}');
		expect(await fs.readFile(path.join(scratch, 'pkg.tgz'), 'utf8')).toBe('packed bytes');
		expect(await fs.readFile(path.join(scratch, 'pnpm-lock.yaml'), 'utf8')).toBe(
			'lockfileVersion: 9',
		);
		await expect(fs.stat(path.join(scratch, 'node_modules'))).rejects.toMatchObject({
			code: 'ENOENT',
		});
		await expect(fs.stat(path.join(scratch, 'cold-pnpm-store'))).rejects.toMatchObject({
			code: 'ENOENT',
		});
	});

	it('preserves external failure evidence and propagates the error after removing scratch', async () => {
		const evidenceDir = path.join(baseDir, 'external-evidence');
		const failure = new Error('boom');
		let scratch = '';
		await expect(
			withClosureScratch({ prefix: 'closure-', baseDir, evidenceDir }, async (context) => {
				scratch = context.scratch;
				await populateScratch(context);
				await writeFixtureFile(path.join(context.evidence, 'failure.log'), 'failure details');
				throw failure;
			}),
		).rejects.toBe(failure);

		await expect(fs.stat(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
		expect(await fs.readFile(path.join(evidenceDir, 'failure.log'), 'utf8')).toBe(
			'failure details',
		);
	});

	it.each([false, true])('keeps all scratch when opted in (failure: %s)', async (failRun) => {
		const failure = new Error('boom');
		let scratch = '';
		const result = withClosureScratch(
			{ prefix: 'closure-', baseDir, keepScratch: true },
			async (context) => {
				scratch = context.scratch;
				await populateScratch(context);
				if (failRun) throw failure;
			},
		);
		if (failRun) await expect(result).rejects.toBe(failure);
		else await result;

		expect(await fs.readFile(path.join(scratch, 'evidence/report.log'), 'utf8')).toBe(
			'closure report',
		);
		expect(await fs.readFile(path.join(scratch, 'node_modules/pkg/index.js'), 'utf8')).toBe(
			'export {};',
		);
		expect(await fs.readFile(path.join(scratch, 'cold-pnpm-store/content/blob'), 'utf8')).toBe(
			'store blob',
		);
	});

	it('treats a sibling with the scratch name prefix as external evidence', async () => {
		const scratch = await fs.mkdtemp(path.join(baseDir, 'closure-'));
		const evidenceDir = `${scratch}-evidence`;
		vi.spyOn(fs, 'mkdtemp').mockResolvedValueOnce(scratch);
		await withClosureScratch({ prefix: 'closure-', baseDir, evidenceDir }, async (context) => {
			expect(context.evidenceInsideScratch).toBe(false);
			await populateScratch(context);
		});

		await expect(fs.stat(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
		expect(await fs.readFile(path.join(evidenceDir, 'report.log'), 'utf8')).toBe('closure report');
	});

	it('uses canonical containment when an external symlink points into scratch', async () => {
		const scratch = await fs.mkdtemp(path.join(baseDir, 'closure-'));
		const internalEvidence = path.join(scratch, 'evidence');
		await fs.mkdir(internalEvidence);
		const evidenceDir = path.join(baseDir, 'evidence-link');
		await fs.symlink(internalEvidence, evidenceDir);
		vi.spyOn(fs, 'mkdtemp').mockResolvedValueOnce(scratch);
		const failure = new Error('boom');
		await expect(
			withClosureScratch({ prefix: 'closure-', baseDir, evidenceDir }, async (context) => {
				expect(context.evidenceInsideScratch).toBe(true);
				await populateScratch(context);
				throw failure;
			}),
		).rejects.toBe(failure);

		expect(await fs.readFile(path.join(internalEvidence, 'report.log'), 'utf8')).toBe(
			'closure report',
		);
		await expect(fs.stat(path.join(scratch, 'node_modules'))).rejects.toMatchObject({
			code: 'ENOENT',
		});
	});

	it('applies private directory permissions when requested', async () => {
		await withClosureScratch(
			{ prefix: 'closure-', baseDir, directoryMode: 0o700 },
			async (context) => {
				expect((await fs.stat(context.scratch)).mode & 0o777).toBe(0o700);
				expect((await fs.stat(context.evidence)).mode & 0o777).toBe(0o700);
			},
		);
	});

	it('surfaces cleanup errors after a successful run', async () => {
		const cleanupError = new Error('cleanup denied');
		vi.spyOn(fs, 'rm').mockRejectedValueOnce(cleanupError);

		await expect(
			withClosureScratch({ prefix: 'closure-', baseDir }, async (context) => {
				await populateScratch(context);
			}),
		).rejects.toBe(cleanupError);
	});

	it('reports cleanup errors without masking the original run error', async () => {
		const failure = new Error('boom');
		const cleanupError = new Error('cleanup denied');
		const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
		vi.spyOn(fs, 'rm').mockRejectedValueOnce(cleanupError);

		await expect(
			withClosureScratch({ prefix: 'closure-', baseDir }, async () => {
				throw failure;
			}),
		).rejects.toBe(failure);
		expect(stderr).toHaveBeenCalledWith(expect.stringContaining('cleanup denied'));
	});
});
