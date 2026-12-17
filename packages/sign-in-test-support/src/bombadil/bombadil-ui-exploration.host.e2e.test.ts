/**
 * Bombadil UI exploration of the sign-in, approvals and admin surfaces, each against its own
 * disposable loopback target, with the known-wrong fault runs that show the approvals and admin
 * properties catch their named wrong behavior. Same runner as `pnpm verify:sign-in:bombadil`.
 * Sign-in runs on both harness hosts; the Node harness keeps a Vitest clock, so its run lives here
 * and not in the driver.
 * Evidence is written to a private temporary directory, kept when a run fails and removed when
 * every run passes.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
	surfaceExplorationContracts,
	type ExplorationRunPurpose,
	type ExplorationViewportProfile,
	type ExplorationSurfaceName,
} from '#sign-in-test-support/bombadil/exploration-evidence';
import {
	runSurfaceExploration,
	type SignInHarnessHost,
} from '#sign-in-test-support/bombadil/exploration-runner';

/** The driver's default and minimum budget: the specs' witnesses are bounded at 12 seconds. */
const timeLimitSeconds = 15;

let evidenceDir = '';
let everyRunPassed = true;

beforeAll(async () => {
	evidenceDir = await mkdtemp(path.join(tmpdir(), 'switchboard-bombadil-ui-e2e-'));
});

afterAll(async () => {
	if (everyRunPassed) await rm(evidenceDir, { recursive: true, force: true });
	else process.stderr.write(`Bombadil UI evidence kept in ${evidenceDir}\n`);
});

async function exploreAndRequirePass(
	surface: ExplorationSurfaceName,
	purpose: ExplorationRunPurpose,
	options: { host?: SignInHarnessHost; viewportProfile?: ExplorationViewportProfile } = {},
): Promise<void> {
	const { host = 'cloudflare', viewportProfile = 'desktop' } = options;
	const hostEvidenceDir = path.join(evidenceDir, host);
	try {
		await mkdir(hostEvidenceDir, { recursive: true, mode: 0o700 });
		const run = await runSurfaceExploration({
			surface,
			purpose,
			timeLimitSeconds,
			evidenceDir: hostEvidenceDir,
			host,
			viewportProfile,
		});
		expect(
			run.verdict,
			`${surface} ${purpose.kind} on ${host}: evidence in ${hostEvidenceDir}`,
		).toEqual({
			kind: 'pass',
			summary: expect.any(String),
		});
		expect(run.viewportProfile).toBe(viewportProfile);
		expect(run.viewport).toEqual(
			viewportProfile === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 800 },
		);
		expect(run.trace.sampledStates).toBeGreaterThan(0);
		expect(run.reachLog.findings).toEqual([]);
	} catch (error) {
		// A failed verdict and a thrown startup, process or trace error both keep the evidence.
		everyRunPassed = false;
		process.stderr.write(
			`${surface} ${purpose.kind} on ${host} failed; evidence kept in ${hostEvidenceDir}\n`,
		);
		throw error;
	}
}

describe('Bombadil UI exploration', () => {
	it.each(['sign-in', 'approvals', 'admin'] as const)('%s on a 390×844 phone', async (surface) => {
		await exploreAndRequirePass(surface, { kind: 'green' }, { viewportProfile: 'phone' });
	});
	it('sign-in: the real harness page stays on loopback, keeps its card and takes passkey and keyboard actions', async () => {
		await exploreAndRequirePass('sign-in', { kind: 'green' });
	});

	it('sign-in on the Node harness: the same properties hold against Node + SQLite', async () => {
		await exploreAndRequirePass('sign-in', { kind: 'green' }, { host: 'node' });
	});

	it('approvals: tab counts, terminal cards and the workspace filter hold while tabs, filters and decisions are taken', async () => {
		await exploreAndRequirePass('approvals', { kind: 'green' });
	});

	it('approvals: a Decided count skewed by one is caught by tabCountConservation after a decision', async () => {
		const { fault } = surfaceExplorationContracts.approvals;
		await exploreAndRequirePass('approvals', { kind: 'known-wrong', fault });
	});

	it('admin: navigation, overlays and list counts hold across Workspaces (with the machine revoke control), People and Security', async () => {
		await exploreAndRequirePass('admin', { kind: 'green' });
	});

	it('admin: a workspace header count one above its rows is caught by countConsistency after a sheet or dialog opens', async () => {
		const { fault } = surfaceExplorationContracts.admin;
		await exploreAndRequirePass('admin', { kind: 'known-wrong', fault });
	});
});
