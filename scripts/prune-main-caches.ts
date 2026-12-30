import { spawnSync } from 'node:child_process';

import { z } from 'zod';

const mainRef = 'refs/heads/main';
const pnpmKey = /^Linux-pnpm-store-[a-f0-9]{64}$/u;
const playwrightKey = /^Linux-playwright-[0-9.]+-chromium-headless-shell$/u;
const legacyPnpmKey = /^node-cache-Linux-x64-pnpm-[a-f0-9]{64}$/u;
const workspaceBuildKey = /^Linux-node[0-9.]+-workspace-build-[a-f0-9]{64}$/u;
const activeStatuses = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const budgetBytes = 10_000_000_000;
const pageSize = 100;

const argumentsSchema = z.union([z.tuple([]), z.tuple([z.literal('--plan')])]);
const environmentSchema = z.object({
	GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/u),
	GITHUB_RUN_ID: z
		.string()
		.regex(/^[1-9]\d*$/u)
		.transform(Number)
		.pipe(z.int().positive()),
	ACTIVE_PNPM_CACHE_KEY: z.string().regex(pnpmKey),
	ACTIVE_PLAYWRIGHT_CACHE_KEY: z.string().regex(playwrightKey),
});
const invocationSchema = z.discriminatedUnion('plan', [
	z.strictObject({ plan: z.literal(false), env: environmentSchema }),
	z.strictObject({
		plan: z.literal(true),
		env: environmentSchema.partial({ GITHUB_RUN_ID: true }),
	}),
]);

// GitHub returns additional cache metadata. Only these fields participate in pruning.
const cacheEntrySchema = z.object({
	id: z.int().positive(),
	ref: z.string().regex(/\S/u),
	key: z.string().min(1),
	size_in_bytes: z.int().nonnegative(),
});
const cachePageSchema = z.object({
	total_count: z.int().nonnegative(),
	actions_caches: z.array(cacheEntrySchema).max(pageSize),
});
const workflowRunSchema = z.strictObject({
	id: z.int().positive(),
	status: z.string().regex(/\S/u),
});
const workflowRunsSchema = z.strictObject({ workflow_runs: z.array(workflowRunSchema) });
type CacheEntry = z.infer<typeof cacheEntrySchema>;
type WorkflowRun = z.infer<typeof workflowRunSchema>;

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

function parseInvocation(cli: PrunerCli): z.infer<typeof invocationSchema> {
	const args = argumentsSchema.safeParse(cli.args);
	if (!args.success) throw new PruningError('Usage: node scripts/prune-main-caches.ts [--plan]');
	const invocation = invocationSchema.safeParse({ plan: args.data.length === 1, env: cli.env });
	if (!invocation.success) {
		const field = invocation.error.issues[0]?.path[1] ?? 'environment';
		throw new PruningError(`Invalid or missing ${String(field)}`);
	}
	return invocation.data;
}

function readApi(gh: PrunerCli['gh'], endpoint: string, jq?: string): unknown {
	const result = gh(jq === undefined ? ['api', endpoint] : ['api', endpoint, '--jq', jq]);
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
		const response = cachePageSchema.safeParse(
			readApi(gh, `${base}/caches?per_page=${pageSize}&page=${page}`),
		);
		if (!response.success) throw new PruningError('Malformed cache listing');
		const { total_count: count, actions_caches: entries } = response.data;
		total ??= count;
		if (total !== count || entries.length !== Math.min(pageSize, total - caches.size)) {
			throw new PruningError('Incomplete or changing cache listing');
		}
		for (const cache of entries) {
			if (caches.has(cache.id)) throw new PruningError('Duplicate cache id');
			caches.set(cache.id, cache);
		}
		if (caches.size === total) return [...caches.values()];
	}
}

function shouldDeferForOtherPush(gh: PrunerCli['gh'], base: string, runId: number): boolean {
	const response = workflowRunsSchema.safeParse(
		readApi(
			gh,
			`${base}/workflows/ci.yml/runs?event=push&branch=main&per_page=100`,
			'{workflow_runs: [.workflow_runs[] | {id, status}]}',
		),
	);
	if (!response.success) throw new PruningError('Malformed workflow run listing');
	return response.data.workflow_runs.some(
		(run: WorkflowRun): boolean =>
			(run.id !== runId && activeStatuses.has(run.status)) || run.id > runId,
	);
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
	const { gh, log } = cli;
	const { plan, env } = parseInvocation(cli);
	const base = `repos/${env.GITHUB_REPOSITORY}/actions`;
	const caches = listCaches(gh, base);
	let remaining = caches.reduce(
		(sum: number, cache: CacheEntry): number => sum + cache.size_in_bytes,
		0,
	);
	if (!Number.isSafeInteger(remaining)) throw new PruningError('Unsafe cache byte total');
	if (!plan && shouldDeferForOtherPush(gh, base, env.GITHUB_RUN_ID)) {
		log('Deferring cache pruning while another main push is active or newer');
	} else {
		for (const cache of planDeletions(
			caches,
			env.ACTIVE_PNPM_CACHE_KEY,
			env.ACTIVE_PLAYWRIGHT_CACHE_KEY,
		)) {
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

if (import.meta.main) {
	process.exitCode = runCachePruner({
		args: process.argv.slice(2),
		env: process.env,
		gh: (args: readonly string[]): GhResult =>
			spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }),
		log: (message: string): void => {
			process.stdout.write(`${message}\n`);
		},
		warn: (message: string): void => {
			process.stderr.write(`${message}\n`);
		},
	});
}
