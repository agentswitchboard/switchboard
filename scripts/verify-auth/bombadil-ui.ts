/** Bombadil UI exploration of Switchboard's sign-in, approvals and admin web surfaces. Use --help.
 * Input: [--surface <all|sign-in|approvals|admin>] [--host cloudflare] [--viewport <desktop|phone|all>] [--time-limit <s>]
 *        [--evidence-dir <dir>] [--fault-check] [--help].
 * Run from the repository root after `pnpm build`: pnpm verify:sign-in:bombadil --fault-check
 * Each surface runs against its own disposable loopback target; traces, logs, reach logs and
 * bombadil-ui-report.json stay in the private evidence directory. Exits 0 when every run passes.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import {
	explorationSurfaceNames,
	explorationViewportProfiles,
	type ExplorationViewportProfile,
	surfaceExplorationContracts,
	type ExplorationRunPurpose,
	type ExplorationSurfaceName,
} from '../../packages/sign-in-test-support/src/bombadil/exploration-evidence.js';

export const defaultTimeLimitSeconds = 15;
/** The specs' witnesses must be reached within 12 s; a run needs room past that bound. */
export const minimumTimeLimitSeconds = 15;
const maximumTimeLimitSeconds = 600;
const reportFileName = 'bombadil-ui-report.json';

function describeSurfaces(): string {
	return explorationSurfaceNames
		.map((surface) => {
			const contract = surfaceExplorationContracts[surface];
			const fault =
				contract.fault === null
					? 'no known-wrong fault (green run only)'
					: `known-wrong ?fault=${contract.fault.name} must violate ${contract.fault.expectedProperty}`;
			return `  ${surface.padEnd(10)} properties: ${contract.properties.join(', ')}\n  ${''.padEnd(10)} witness: ${contract.witnessProperty} (${contract.witnessSteps.join(', ')})\n  ${''.padEnd(10)} ${fault}`;
		})
		.join('\n');
}

export const bombadilUiHelpText = `Verify Switchboard web UI: Bombadil property-based exploration (Bombadil 0.8.1).
Success: every green run samples states, reaches its witness, violates no property, stays on its
loopback origin and keeps a clean reach log; with --fault-check every known-wrong run exits 2 on
its named property after its witness step.

Usage:
  pnpm verify:sign-in:bombadil [--surface <all|sign-in|approvals|admin>] [--host cloudflare] [--viewport <desktop|phone|all>]
                               [--time-limit <seconds>] [--evidence-dir <dir>] [--fault-check] [--help]

Options:
  --viewport <profile>  desktop (1280×800, default), phone (390×844) or all.
  --surface <name>      Surface to explore (default: all).
  --host cloudflare     Sign-in harness host: workerd + D1 (the default and only host here; the
                        Node harness keeps a Vitest clock, so its sign-in run is a case of
                        bombadil-ui-exploration.host.e2e.test.ts).
  --time-limit <s>      Bombadil time limit per run, ${String(minimumTimeLimitSeconds)}-${String(maximumTimeLimitSeconds)} seconds (default: ${String(defaultTimeLimitSeconds)}).
  --evidence-dir <dir>  Private evidence directory (default: a new mkdtemp directory under the OS temp dir).
  --fault-check         Also run each surface's known-wrong fixture fault (approvals, admin).
  --help                Show this help text and exit 0.

Surfaces:
${describeSurfaces()}

Readiness: each target is a loopback server this run starts (the sign-in surface starts the real
local auth harness behind a recording proxy); Bombadil starts once it listens. Requires a prior
\`pnpm build\` and a Chrome or Chromium Bombadil can launch.

Evidence: <surface>-<desktop|phone>-<green|known-wrong>.bombadil-trace, .log and .reach-log.json, and
${reportFileName} (mode 0600). Traces hold screenshots: keep them private, never commit them.
Cleanup: every server and harness this run starts is closed before exit; evidence is kept.

Exit codes: 0 every run passed; 1 a run failed or was unknown, invalid arguments, or an error.
`;

export type BombadilUiArgs =
	| { readonly kind: 'help' }
	| {
			readonly kind: 'run';
			readonly viewportProfiles: readonly ExplorationViewportProfile[];
			readonly surfaces: readonly ExplorationSurfaceName[];
			readonly host: 'cloudflare';
			readonly timeLimitSeconds: number;
			readonly evidenceDir: string | null;
			readonly faultCheck: boolean;
	  };

export class BombadilUiArgumentError extends Error {}

function parseSurface(value: string): readonly ExplorationSurfaceName[] {
	if (value === 'all') return explorationSurfaceNames;
	const surface = explorationSurfaceNames.find((name) => name === value);
	if (surface === undefined) {
		throw new BombadilUiArgumentError(
			`--surface must be all or one of ${explorationSurfaceNames.join(', ')}`,
		);
	}
	return [surface];
}

function parseTimeLimit(value: string): number {
	const seconds = Number(value);
	if (
		!/^\d+$/u.test(value) ||
		seconds < minimumTimeLimitSeconds ||
		seconds > maximumTimeLimitSeconds
	) {
		throw new BombadilUiArgumentError(
			`--time-limit must be an integer between ${String(minimumTimeLimitSeconds)} and ${String(maximumTimeLimitSeconds)}`,
		);
	}
	return seconds;
}

export function parseBombadilUiArgs(argv: readonly string[]): BombadilUiArgs {
	if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
	let viewportProfiles: readonly ExplorationViewportProfile[] = ['desktop'];
	let surfaces: readonly ExplorationSurfaceName[] = explorationSurfaceNames;
	let timeLimitSeconds = defaultTimeLimitSeconds;
	let evidenceDir: string | null = null;
	let faultCheck = false;
	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index];
		if (flag === '--fault-check') {
			faultCheck = true;
			continue;
		}
		const value = argv[index + 1];
		if (value === undefined || value.trim().length === 0 || value.startsWith('--')) {
			throw new BombadilUiArgumentError(`${flag ?? 'option'} requires a value. See --help.`);
		}
		index += 1;
		switch (flag) {
			case '--surface':
				surfaces = parseSurface(value);
				break;
			case '--viewport':
				if (value === 'all') viewportProfiles = explorationViewportProfiles;
				else if (value === 'phone' || value === 'desktop') viewportProfiles = [value];
				else throw new BombadilUiArgumentError('--viewport must be desktop, phone or all');
				break;
			case '--host':
				if (value === 'node') {
					throw new BombadilUiArgumentError(
						'--host node runs only inside Vitest (the Node harness keeps a Vitest clock): run packages/sign-in-test-support/src/bombadil/bombadil-ui-exploration.host.e2e.test.ts',
					);
				}
				if (value !== 'cloudflare') throw new BombadilUiArgumentError('--host must be cloudflare');
				break;
			case '--time-limit':
				timeLimitSeconds = parseTimeLimit(value);
				break;
			case '--evidence-dir':
				evidenceDir = value;
				break;
			default:
				throw new BombadilUiArgumentError(`Unknown argument ${flag ?? ''}. See --help.`);
		}
	}
	return {
		kind: 'run',
		surfaces,
		viewportProfiles,
		host: 'cloudflare',
		timeLimitSeconds,
		evidenceDir,
		faultCheck,
	};
}

/** One exploration the driver will run: a surface and whether it is the green or known-wrong run. */
type ExplorationPlan = {
	readonly viewportProfile: ExplorationViewportProfile;
	readonly surface: ExplorationSurfaceName;
	readonly purpose: ExplorationRunPurpose;
};

/**
 * Runs the plans one after another, never two at once (each run owns one browser and one loopback
 * target), and returns their records in plan order.
 */
export async function runPlansSerially<RunRecord>(
	plans: readonly ExplorationPlan[],
	runOne: (plan: ExplorationPlan) => Promise<RunRecord>,
	index = 0,
	results: readonly RunRecord[] = [],
): Promise<readonly RunRecord[]> {
	const plan = plans[index];
	if (plan === undefined) return results;
	const record = await runOne(plan);
	return runPlansSerially(plans, runOne, index + 1, [...results, record]);
}

export function buildExplorationPlans(
	options: Extract<BombadilUiArgs, { kind: 'run' }>,
): ExplorationPlan[] {
	return options.viewportProfiles.flatMap((viewportProfile) =>
		options.surfaces.flatMap((surface): ExplorationPlan[] => {
			const { fault } = surfaceExplorationContracts[surface];
			const plans: ExplorationPlan[] = [{ surface, viewportProfile, purpose: { kind: 'green' } }];
			if (options.faultCheck && fault !== null)
				plans.push({ surface, viewportProfile, purpose: { kind: 'known-wrong', fault } });
			return plans;
		}),
	);
}

async function main(): Promise<void> {
	let options: BombadilUiArgs;
	try {
		options = parseBombadilUiArgs(process.argv.slice(2));
	} catch (error) {
		if (!(error instanceof BombadilUiArgumentError)) throw error;
		process.stderr.write(`bombadil-ui error: ${error.message}\n`);
		process.exitCode = 1;
		return;
	}
	if (options.kind === 'help') {
		process.stdout.write(bombadilUiHelpText);
		return;
	}
	const evidenceDir =
		options.evidenceDir ?? (await mkdtemp(path.join(tmpdir(), 'switchboard-bombadil-ui-')));
	await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
	const { runSurfaceExploration } =
		await import('../../packages/sign-in-test-support/src/bombadil/exploration-runner.js');
	const plans = buildExplorationPlans(options);
	const runs = await runPlansSerially(plans, async ({ surface, purpose, viewportProfile }) => {
		process.stdout.write(`${surface} ${viewportProfile} ${purpose.kind}: exploring…\n`);
		const run = await runSurfaceExploration({
			surface,
			viewportProfile,
			purpose,
			timeLimitSeconds: options.timeLimitSeconds,
			evidenceDir,
			host: options.host,
		});
		const detail =
			run.verdict.kind === 'pass' ? run.verdict.summary : run.verdict.reasons.join('; ');
		process.stdout.write(
			`${surface} ${viewportProfile} ${purpose.kind}: ${run.verdict.kind.toUpperCase()} (exit ${String(run.exitCode)}, ${String(run.trace.sampledStates)} states, ${String(run.reachLog.requests)} loopback requests) ${detail}\n`,
		);
		return run;
	});
	const verdict = runs.every((run) => run.verdict.kind === 'pass') ? 'PASS' : 'FAIL';
	await writeFile(
		path.join(evidenceDir, reportFileName),
		`${JSON.stringify({ verdict, viewportProfiles: options.viewportProfiles, host: options.host, timeLimitSeconds: options.timeLimitSeconds, runs }, null, '\t')}\n`,
		{ mode: 0o600 },
	);
	process.stdout.write(`Bombadil UI exploration: ${verdict}\nEvidence: ${evidenceDir}\n`);
	if (verdict === 'FAIL') process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
