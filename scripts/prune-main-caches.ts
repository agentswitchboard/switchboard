import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const mainRef = 'refs/heads/main';
const pnpmKey = /^Linux-pnpm-store-[a-f0-9]{64}$/u;
const playwrightKey = /^Linux-playwright-[0-9.]+-chromium-headless-shell$/u;
const legacyPnpmKey = /^node-cache-Linux-x64-pnpm-[a-f0-9]{64}$/u;
const workspaceBuildKey = /^Linux-node[0-9.]+-workspace-build-[a-f0-9]{64}$/u;
const activeStatuses = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const budgetBytes = 10_000_000_000;
const pageSize = 100;

interface CacheEntry {
	readonly id: number;
	readonly ref: string;
	readonly key: string;
	readonly size_in_bytes: number;
}

interface GhResult {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

interface PrunerCli {
	readonly args: readonly string[];
	readonly env: NodeJS.ProcessEnv;
	readonly gh: (args: readonly string[]) => GhResult;
	readonly log: (message: string) => void;
	readonly warn: (message: string) => void;
}

class PruningError extends Error {}

function validatedInput(env: NodeJS.ProcessEnv, name: string, pattern: RegExp): string {
	const value = env[name];
	if (!value || !pattern.test(value)) throw new PruningError(`Invalid or missing ${name}`);
	return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseCache(value: unknown): CacheEntry {
	if (
		!isRecord(value) ||
		!isCount(value.id) ||
		value.id === 0 ||
		typeof value.ref !== 'string' ||
		!value.ref.trim() ||
		typeof value.key !== 'string' ||
		!value.key ||
		!isCount(value.size_in_bytes)
	)
		throw new PruningError('Malformed cache entry');
	return { id: value.id, ref: value.ref, key: value.key, size_in_bytes: value.size_in_bytes };
}

function readApi(gh: PrunerCli['gh'], endpoint: string): unknown {
	const result = gh(['api', endpoint]);
	if (result.status !== 0) throw new PruningError(`GET failed for ${endpoint}`);
	try {
		return JSON.parse(result.stdout);
	} catch {
		throw new PruningError(`Invalid JSON for ${endpoint}`);
	}
}

function listCaches(gh: PrunerCli['gh'], base: string): CacheEntry[] {
	const caches = new Map<number, CacheEntry>();
	let total: number | undefined;
	for (let page = 1; ; page++) {
		const response = readApi(gh, `${base}/caches?per_page=${pageSize}&page=${page}`);
		if (
			!isRecord(response) ||
			!isCount(response.total_count) ||
			!Array.isArray(response.actions_caches)
		) {
			throw new PruningError('Malformed cache listing');
		}
		total ??= response.total_count;
		const entries: unknown[] = response.actions_caches;
		if (
			total !== response.total_count ||
			entries.length !== Math.min(pageSize, total - caches.size)
		) {
			throw new PruningError('Incomplete or changing cache listing');
		}
		for (const entry of entries) {
			const cache = parseCache(entry);
			if (caches.has(cache.id)) throw new PruningError('Duplicate cache id');
			caches.set(cache.id, cache);
		}
		if (caches.size === total) return [...caches.values()];
	}
}

function anotherPushActive(gh: PrunerCli['gh'], base: string, runId: number): boolean {
	const response = readApi(gh, `${base}/workflows/ci.yml/runs?event=push&branch=main&per_page=100`);
	if (!isRecord(response) || !Array.isArray(response.workflow_runs)) {
		throw new PruningError('Malformed workflow run listing');
	}
	const runs: unknown[] = response.workflow_runs;
	return runs.some((run: unknown): boolean => {
		if (
			!isRecord(run) ||
			!isCount(run.id) ||
			run.id === 0 ||
			typeof run.status !== 'string' ||
			!run.status
		) {
			throw new PruningError('Malformed workflow run');
		}
		return run.id !== runId && activeStatuses.has(run.status);
	});
}

function planDeletions(
	caches: readonly CacheEntry[],
	pnpm: string,
	playwright: string,
): CacheEntry[] {
	const missing = new Set([pnpm, playwright]);
	const unknownKeys: string[] = [];
	const deletions: CacheEntry[] = [];
	for (const cache of caches) {
		if (cache.ref !== mainRef) continue;
		const { key } = cache;
		if (key === pnpm || key === playwright) {
			missing.delete(key);
		} else if (
			pnpmKey.test(key) ||
			playwrightKey.test(key) ||
			legacyPnpmKey.test(key) ||
			workspaceBuildKey.test(key)
		) {
			deletions.push(cache);
		} else {
			unknownKeys.push(key);
		}
	}
	if (unknownKeys.length)
		throw new PruningError(`Unknown main cache keys: ${JSON.stringify(unknownKeys)}`);
	if (missing.size)
		throw new PruningError(`Missing active main cache keys: ${[...missing].join(', ')}`);
	return deletions;
}

function deleteCache(cli: PrunerCli, base: string, id: number): void {
	const result = cli.gh(['api', '--method', 'DELETE', `${base}/caches/${id}`]);
	if (result.status === 0) return;
	// gh reports HTTP failures on stderr. Never forward raw command output.
	const httpStatus = /\bHTTP (\d{3})\b/u.exec(result.stderr)?.[1];
	if (result.status === 1 && httpStatus === '404') {
		cli.warn(`Cache ${id} already gone (HTTP 404)`);
		return;
	}
	throw new PruningError(
		`DELETE failed for cache ${id} (${httpStatus ? `HTTP ${httpStatus}` : 'gh failure'})`,
	);
}

function pruneMainCaches(cli: PrunerCli): void {
	const { args, env, gh, log } = cli;
	const plan = args.length === 1 && args[0] === '--plan';
	if (!plan && args.length)
		throw new PruningError('Usage: node scripts/prune-main-caches.ts [--plan]');
	const repo = validatedInput(env, 'GITHUB_REPOSITORY', /^[\w.-]+\/[\w.-]+$/u);
	const pnpm = validatedInput(env, 'ACTIVE_PNPM_CACHE_KEY', pnpmKey);
	const playwright = validatedInput(env, 'ACTIVE_PLAYWRIGHT_CACHE_KEY', playwrightKey);
	const runId = env.GITHUB_RUN_ID;
	if (
		(!plan || runId !== undefined) &&
		(!runId || !/^[1-9]\d*$/u.test(runId) || !Number.isSafeInteger(Number(runId)))
	) {
		throw new PruningError('Invalid or missing GITHUB_RUN_ID');
	}
	const base = `repos/${repo}/actions`;
	const caches = listCaches(gh, base);
	let remaining = caches.reduce(
		(sum: number, cache: CacheEntry): number => sum + cache.size_in_bytes,
		0,
	);
	if (!Number.isSafeInteger(remaining)) throw new PruningError('Unsafe cache byte total');
	if (!plan && anotherPushActive(gh, base, Number(runId))) {
		log('Deferring cache pruning while another main push is active');
	} else {
		for (const cache of planDeletions(caches, pnpm, playwright)) {
			if (!plan) deleteCache(cli, base, cache.id);
			log(`${plan ? 'Would prune' : 'Pruned'} cache ${cache.id} ${cache.key}`);
			remaining -= cache.size_in_bytes;
		}
	}
	log(`${plan ? 'Projected remaining' : 'Remaining'} across all refs: ${remaining} bytes`);
	if (remaining > budgetBytes)
		throw new PruningError(`Repository cache budget exceeded: ${remaining} bytes exceeds 10 GB`);
}

export function runCachePruner(cli: PrunerCli): number {
	try {
		pruneMainCaches(cli);
		return 0;
	} catch (error) {
		const message = error instanceof PruningError ? error.message : 'Cache pruning failed';
		const token = cli.env.GH_TOKEN;
		cli.warn(token ? message.replaceAll(token, '[redacted]') : message);
		return 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	process.exitCode = runCachePruner({
		args: process.argv.slice(2),
		env: process.env,
		gh: (args: readonly string[]): GhResult => spawnSync('gh', args, { encoding: 'utf8' }),
		log: (message: string): void => {
			process.stdout.write(`${message}\n`);
		},
		warn: (message: string): void => {
			process.stderr.write(`${message}\n`);
		},
	});
}
