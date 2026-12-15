import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface ClosureScratchOptions {
	readonly prefix: string;
	readonly baseDir?: string;
	readonly evidenceDir?: string;
	readonly keepScratch?: boolean;
	readonly directoryMode?: number;
}

export interface ClosureScratchContext {
	readonly scratch: string;
	readonly evidence: string;
	readonly evidenceInsideScratch: boolean;
}

async function cleanupClosureScratch(
	scratch: string,
	evidenceInsideScratch: boolean,
	failed: boolean,
): Promise<void> {
	try {
		if (failed && evidenceInsideScratch) {
			await fs.rm(path.join(scratch, 'node_modules'), { recursive: true, force: true });
			await fs.rm(path.join(scratch, 'cold-pnpm-store'), { recursive: true, force: true });
		} else {
			await fs.rm(scratch, { recursive: true, force: true });
		}
	} catch (cleanupError) {
		if (!failed) throw cleanupError;
		process.stderr.write(
			`Closure scratch cleanup failed for ${scratch}: ${String(cleanupError)}\n`,
		);
	}
}

export async function withClosureScratch<TResult>(
	options: ClosureScratchOptions,
	run: (context: ClosureScratchContext) => Promise<TResult>,
): Promise<TResult> {
	const scratch = await fs.mkdtemp(path.join(options.baseDir ?? tmpdir(), options.prefix));
	let evidenceInsideScratch = true;
	let failed = true;
	try {
		if (options.directoryMode !== undefined) await fs.chmod(scratch, options.directoryMode);
		const evidence =
			options.evidenceDir === undefined
				? path.join(scratch, 'evidence')
				: path.resolve(options.evidenceDir);
		await fs.mkdir(evidence, {
			recursive: true,
			...(options.directoryMode === undefined ? {} : { mode: options.directoryMode }),
		});
		const scratchReal = await fs.realpath(scratch);
		const evidenceReal = await fs.realpath(evidence);
		const evidenceRelative = path.relative(scratchReal, evidenceReal);
		evidenceInsideScratch =
			evidenceRelative === '' ||
			(evidenceRelative !== '..' &&
				!evidenceRelative.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(evidenceRelative));
		const result = await run({ scratch, evidence, evidenceInsideScratch });
		failed = false;
		return result;
	} finally {
		if (options.keepScratch !== true) {
			await cleanupClosureScratch(scratch, evidenceInsideScratch, failed);
		}
	}
}
