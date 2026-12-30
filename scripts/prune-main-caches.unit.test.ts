import { describe, expect, it } from 'vitest';

import { runCachePruner } from './prune-main-caches.ts';

const main = 'refs/heads/main';
const pull = 'refs/pull/123/merge';
const pnpm = `Linux-pnpm-store-${'a'.repeat(64)}`;
const browser = 'Linux-playwright-1.61.1-chromium-headless-shell';
const retired = [
	`Linux-pnpm-store-${'b'.repeat(64)}`,
	'Linux-playwright-1.60.0-chromium-headless-shell',
	`node-cache-Linux-x64-pnpm-${'c'.repeat(64)}`,
	`Linux-node24.7.0-workspace-build-${'d'.repeat(64)}`,
];
const active = [pnpm, browser].map((key: string, index: number) => ({
	id: index + 1,
	ref: main,
	key,
	size_in_bytes: 10,
}));
const candidates = retired.map((key: string, index: number) => ({
	id: index + 3,
	ref: main,
	key,
	size_in_bytes: 20,
}));
const baseline = [...active, ...candidates];
const repo = 'repos/example/project/actions';
const runs = `api ${repo}/workflows/ci.yml/runs?event=push&branch=main&per_page=100 --jq {workflow_runs: [.workflow_runs[] | {id, status}]}`;
const listing = `api ${repo}/caches?per_page=100&page=`;
const deletion = `api --method DELETE ${repo}/caches/`;
const environment = {
	GITHUB_REPOSITORY: 'example/project',
	GITHUB_RUN_ID: '42',
	ACTIVE_PNPM_CACHE_KEY: pnpm,
	ACTIVE_PLAYWRIGHT_CACHE_KEY: browser,
	GH_TOKEN: 'synthetic-secret',
};

interface Scenario {
	readonly entries?: readonly unknown[];
	readonly pages?: readonly unknown[];
	readonly workflowRuns?: unknown;
	readonly env?: NodeJS.ProcessEnv;
	readonly args?: readonly string[];
	readonly deleteError?: string;
	readonly failedGet?: string;
}

interface Observation {
	readonly status: number;
	readonly calls: string[];
	readonly stdout: string;
	readonly stderr: string;
}

function exerciseCli(scenario: Scenario = {}): Observation {
	const entries = scenario.entries ?? baseline;
	const calls: string[] = [];
	let stdout = '';
	let stderr = '';
	const status = runCachePruner({
		args: scenario.args ?? [],
		env: { ...environment, ...scenario.env },
		log: (message: string): void => {
			stdout += message;
		},
		warn: (message: string): void => {
			stderr += message;
		},
		gh: (args: readonly string[]) => {
			const command = args.join(' ');
			calls.push(command);
			if (command === scenario.failedGet) {
				return { status: 1, stdout: '', stderr: environment.GH_TOKEN };
			}
			if (command === runs)
				return {
					status: 0,
					stdout: JSON.stringify({
						workflow_runs: scenario.workflowRuns ?? [
							{ id: 42, status: 'in_progress' },
							{ id: 41, status: 'completed' },
						],
					}),
					stderr: '',
				};
			if (command.startsWith(listing)) {
				const page = Number(command.slice(listing.length));
				const response = scenario.pages
					? scenario.pages[page - 1]
					: {
							total_count: entries.length,
							actions_caches: entries.slice((page - 1) * 100, page * 100),
						};
				return { status: 0, stdout: JSON.stringify(response) ?? '', stderr: '' };
			}
			if (!command.startsWith(deletion)) throw new Error('Unexpected gh request');
			const failure = command === `${deletion}3` ? scenario.deleteError : undefined;
			return { status: failure ? 1 : 0, stdout: '', stderr: failure ?? '' };
		},
	});
	expect(stdout + stderr).not.toContain(environment.GH_TOKEN);
	return { status, calls, stdout, stderr };
}

function expectNoDeletion(result: Observation): void {
	expect(result.calls.filter((call: string) => call.includes('DELETE'))).toEqual([]);
}

describe('main cache pruning CLI', () => {
	it('deletes only superseded and retired main ids after checking concurrent pushes', () => {
		const other = [...retired, 'unrecognized'].map((key: string, index: number) => ({
			id: 10 + index,
			ref: index === 0 ? 'refs/heads/feature' : pull,
			key,
			size_in_bytes: 1,
		}));
		const result = exerciseCli({ entries: [...baseline, ...other] });
		expect(result.status).toBe(0);
		expect(result.calls).toEqual([
			`${listing}1`,
			runs,
			...[3, 4, 5, 6].map((id: number) => `${deletion}${id}`),
		]);
		expect(result.stdout).toContain('25 bytes');
	});

	it.each([pnpm, browser])(
		'refuses the entire plan when %s exists only on a PR',
		(missing: string) => {
			const result = exerciseCli({
				entries: baseline.map((entry) => (entry.key === missing ? { ...entry, ref: pull } : entry)),
			});
			expect(result.status).toBe(1);
			expect(result.stderr).toContain(missing);
			expectNoDeletion(result);
		},
	);

	it('reports every unknown main key before deleting even one valid candidate', () => {
		const keys = ['unknown', pnpm + '0', browser + '-extra', environment.GH_TOKEN];
		const result = exerciseCli({
			entries: [
				...baseline,
				...keys.map((key: string, index: number) => ({
					id: index + 10,
					ref: main,
					key,
					size_in_bytes: 0,
				})),
			],
		});
		expect(result.status).toBe(1);
		for (const key of keys.slice(0, 3)) expect(result.stderr).toContain(key);
		expectNoDeletion(result);
	});

	it.each(['in_progress', 'queued', 'waiting', 'requested', 'pending'])(
		'defers for an older %s push',
		(status: string) => {
			const result = exerciseCli({ workflowRuns: [{ id: 41, status }] });
			expect(result.status).toBe(0);
			expect(result.stdout).toContain('Deferring');
			expect(result.stdout).toContain('100 bytes');
			expectNoDeletion(result);
		},
	);

	it('protects newer caches even after the newer push has completed', () => {
		const result = exerciseCli({ workflowRuns: [{ id: 43, status: 'completed' }] });
		expect(result.status).toBe(0);
		expectNoDeletion(result);
		expect(result.stdout).toContain('Deferring');
		expect(result.stdout).toContain('100 bytes');
	});

	it.each(['queued', 'completed'])(
		'checks the unpruned budget when a newer push is %s',
		(status: string) => {
			const result = exerciseCli({
				workflowRuns: [{ id: 43, status }],
				entries: [...baseline, { id: 9, ref: pull, key: 'other', size_in_bytes: 9_999_999_980 }],
			});
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('10 GB');
			expect(result.stderr).toContain('10000000080');
			expectNoDeletion(result);
		},
	);

	it.each([runs, `${listing}1`])(
		'stops before deleting on GET failure for %s',
		(failedGet: string) => {
			const result = exerciseCli({ failedGet });
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('GET failed');
			expectNoDeletion(result);
		},
	);

	it('refuses a truncated second page even if all main keys were on the first', () => {
		const padding = Array.from({ length: 94 }, (_, index: number) => ({
			id: 100 + index,
			key: 'other',
			ref: pull,
			size_in_bytes: 1,
		}));
		const result = exerciseCli({
			pages: [
				{ total_count: 101, actions_caches: [...baseline, ...padding] },
				{ total_count: 101, actions_caches: [] },
			],
		});
		expect(result.status).toBe(1);
		expect(result.calls).toEqual([`${listing}1`, `${listing}2`]);
		expect(result.stderr).toContain('Incomplete');
	});

	it('reads both pages before classifying candidates and uses the second page active keys', () => {
		const padding = Array.from({ length: 99 }, (_, index: number) => ({
			id: 100 + index,
			key: 'other',
			ref: pull,
			size_in_bytes: 1,
		}));
		const result = exerciseCli({ entries: [...padding, ...candidates, ...active] });
		expect(result.status).toBe(0);
		expect(result.calls.slice(0, 3)).toEqual([`${listing}1`, `${listing}2`, runs]);
		expect(result.calls.slice(3)).toEqual([3, 4, 5, 6].map((id: number) => `${deletion}${id}`));
		expect(result.stdout).toContain('119 bytes');
	});

	it('rejects a changed total even when the second page has the expected length', () => {
		const padding = Array.from({ length: 94 }, (_, index: number) => ({
			id: 100 + index,
			key: 'other',
			ref: pull,
			size_in_bytes: 1,
		}));
		const result = exerciseCli({
			pages: [
				{ total_count: 101, actions_caches: [...baseline, ...padding] },
				{ total_count: 102, actions_caches: [{ id: 9, key: pnpm, ref: main, size_in_bytes: 1 }] },
			],
		});
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('changing cache listing');
		expectNoDeletion(result);
	});

	it('rejects an unsafe sum before deleting any caches', () => {
		const result = exerciseCli({
			entries: [
				...baseline,
				{ id: 9, key: pnpm, ref: pull, size_in_bytes: Number.MAX_SAFE_INTEGER },
			],
		});
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('Unsafe cache byte total');
		expectNoDeletion(result);
	});

	it.each([main, pull])(
		'includes %s bytes in the remaining budget with an inclusive limit',
		(ref: string) => {
			const extra = { ref, key: pnpm, id: 9, size_in_bytes: 9_999_999_980 };
			expect(exerciseCli({ entries: [...baseline, extra] }).status).toBe(0);
			const result = exerciseCli({
				entries: [...baseline, { ...extra, size_in_bytes: extra.size_in_bytes + 1 }],
			});
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('10 GB');
			expect(result.stderr).toContain('10000000001');
		},
	);

	it.each([
		['GITHUB_REPOSITORY', 'wrong'],
		['GITHUB_REPOSITORY', 'foo/bar/baz'],
		['GITHUB_RUN_ID', undefined],
		['GITHUB_RUN_ID', '0'],
		['GITHUB_RUN_ID', '01'],
		['GITHUB_RUN_ID', '9007199254740992'],
		['ACTIVE_PNPM_CACHE_KEY', pnpm.toUpperCase()],
		['ACTIVE_PNPM_CACHE_KEY', pnpm.slice(1)],
		['ACTIVE_PLAYWRIGHT_CACHE_KEY', 'Linux-playwright-latest-chromium-headless-shell'],
	] as const)('rejects %s = %s before calling gh', (name: string, value: string | undefined) => {
		const result = exerciseCli({ env: { [name]: value } });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(name);
		expect(result.calls).toEqual([]);
	});

	it('plans without a run id and never deletes', () => {
		const result = exerciseCli({ args: ['--plan'], env: { GITHUB_RUN_ID: undefined } });
		expect(result.status).toBe(0);
		for (const key of retired) expect(result.stdout).toContain(key);
		expectNoDeletion(result);
		expect(exerciseCli({ args: ['--plan'], env: { GITHUB_RUN_ID: '' } }).status).toBe(1);
		expect(exerciseCli({ args: ['--plna'] }).calls).toEqual([]);
	});

	it('warns on HTTP 404 and continues with the next deletion', () => {
		const result = exerciseCli({ deleteError: 'gh: Not Found (HTTP 404)' });
		expect(result.status).toBe(0);
		expect(result.stderr).toContain('404');
		expect(result.calls.at(-1)).toBe(`${deletion}6`);
	});

	it.each(['HTTP 403', 'HTTP 500', 'network failure 404'])(
		'stops at the first DELETE error for %s',
		(failure: string) => {
			const result = exerciseCli({ deleteError: `gh: ${environment.GH_TOKEN} (${failure})` });
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('DELETE');
			expect(result.calls.at(-1)).toBe(`${deletion}3`);
		},
	);

	it.each([
		{ total_count: 7, actions_caches: baseline },
		{ total_count: 5, actions_caches: baseline },
		{ total_count: '6', actions_caches: baseline },
		{ total_count: 6, actions_caches: null },
		{ total_count: 7, actions_caches: [...baseline, baseline[0]] },
		...[
			{ id: 0 },
			{ id: 1.5 },
			{ id: Number.MAX_SAFE_INTEGER + 1 },
			{ ref: '' },
			{ size_in_bytes: -1 },
			{ size_in_bytes: Number.MAX_SAFE_INTEGER + 1 },
			{ size_in_bytes: '9' },
			{ key: null },
		].map((fields) => ({
			total_count: 7,
			actions_caches: [...baseline, { id: 9, key: pnpm, ref: main, size_in_bytes: 1, ...fields }],
		})),
	])('refuses malformed, duplicate or incomplete cache data %#', (page) => {
		const result = exerciseCli({ pages: [page] });
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(/cache/iu);
		expectNoDeletion(result);
	});

	it.each([
		{ workflowRuns: {} },
		{ workflowRuns: [{ id: '43', status: 'queued' }] },
		{ workflowRuns: [{ id: 43 }] },
		{
			workflowRuns: [
				{ id: 41, status: 'queued' },
				{ id: 0, status: 'completed' },
			],
		},
		{ workflowRuns: [{ id: 41, status: 'completed', unexpected: environment.GH_TOKEN }] },
	])('refuses malformed run data %#', (scenario) => {
		const result = exerciseCli(scenario);
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(/run/iu);
		expectNoDeletion(result);
	});
});
