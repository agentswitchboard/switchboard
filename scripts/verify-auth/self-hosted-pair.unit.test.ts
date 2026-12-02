import { expect, it } from 'vitest';

import {
	diffRouterSnapshots,
	evaluateJourneyOutcome,
	pairStatusOutputSchema,
	parseJsoncObject,
	parseRouterProcesses,
	parseScriptArgs,
	validateHealthOutput,
	validateRunningStatus,
	validateStoppedStatus,
	type ExpectedPairTopology,
	type PairHealthOutput,
	type PairStatusOutput,
	type RouterSnapshot,
} from './self-hosted-pair';

const topology: ExpectedPairTopology = {
	name: 'lab',
	signInPort: 9200,
	centralPort: 9300,
	httpsSignInPort: 443,
	httpsCentralPort: 8443,
	expectedConfigHashes: {
		central: 'a'.repeat(64),
		signIn: 'b'.repeat(64),
	},
};

function makeSnapshot(): RouterSnapshot {
	return {
		capturedAt: '2026-12-02T15:00:00.000Z',
		processes: [
			{
				pid: 2353,
				ppid: 1,
				user: 'owner',
				lstart: 'Tue Dec 2 08:14:12 2026',
				command: '/opt/homebrew/bin/codex-router host --router-root /Users/owner/.codex-router',
			},
			{
				pid: 2558,
				ppid: 1,
				user: 'owner',
				lstart: 'Tue Dec 2 08:14:13 2026',
				command: '/opt/homebrew/bin/codex-router serve --port 19741',
			},
		],
		listeners: [
			{ port: 18787, pids: [12424] },
			{ port: 19741, pids: [2558] },
			{ port: 19742, pids: [2353] },
			{ port: 28741, pids: [] },
			{ port: 43127, pids: [] },
		],
		folders: [
			{
				name: '.codex-router',
				kind: 'directory',
				ino: 1001,
				mode: 0o700,
				uid: 501,
				gid: 20,
				mtimeMs: 1796057172000,
			},
		],
	};
}

function makeRunningStatus(): PairStatusOutput {
	return {
		jobs: [
			{
				kind: 'loaded',
				label: 'dev.switchboard.pair.lab.central',
				pid: 4100,
				lastExitStatus: '(never exited)',
				owned: true,
			},
			{
				kind: 'loaded',
				label: 'dev.switchboard.pair.lab.signin',
				pid: 4101,
				lastExitStatus: '0',
				owned: true,
			},
		],
		listeners: [
			{ port: 9300, pids: [4100] },
			{ port: 9200, pids: [4101] },
		],
		https: [
			{ kind: 'own', port: 443, target: 'http://127.0.0.1:9200' },
			{ kind: 'own', port: 8443, target: 'http://127.0.0.1:9300' },
		],
		rpId: 'lab.example.ts.net',
		configHashes: {
			central: 'a'.repeat(64),
			signIn: 'b'.repeat(64),
		},
	};
}

it('strips JSONC comments and trailing commas while preserving URLs inside strings', (): void => {
	const raw = `{
		// Comment with https://ignored.example
		"name": "lab",
		/* Multi-line
		   comment */
		"centralBinary": "/usr/local/bin/codex-router",
		"note": "https://machine.example.ts.net:8443//not-a-comment",
	}`;
	expect(parseJsoncObject(raw)).toEqual({
		name: 'lab',
		centralBinary: '/usr/local/bin/codex-router',
		note: 'https://machine.example.ts.net:8443//not-a-comment',
	});
});

it('captures only codex-router executables outside the pair root across lstart date orders', (): void => {
	const psOutput = [
		' 2353     1 owner Tue Dec  2 08:14:12 2026 /opt/homebrew/bin/codex-router host --router-root /Users/owner/.codex-router',
		' 9001     1 owner Tue Dec  2 10:00:00 2026 /tmp/bin/codex-router central serve --config /Users/owner/.switchboard-pair/lab/config/central-serve.jsonc',
		' 9002     1 owner Tue Dec  2 10:00:01 2026 /usr/bin/node /Users/owner/.codex-router/scratch/session-1/run.js',
		' 2558     1 owner Thu 26 Nov 13:27:05 2026 /opt/homebrew/bin/codex-router serve --port 19741',
	].join('\n');
	const parsed = parseRouterProcesses(psOutput, '/Users/owner/.switchboard-pair/lab');
	expect(parsed.map((entry) => entry.pid)).toEqual([2353, 2558]);
	expect(parsed[0]?.lstart).toBe('Tue Dec 2 08:14:12 2026');
	expect(parsed[1]?.lstart).toBe('Thu 26 Nov 13:27:05 2026');
});

it('fails overall journey outcome if any required step did not run or an unexpected error occurred', (): void => {
	const failures = evaluateJourneyOutcome({
		requiredSteps: ['00-central-help', '02-init-first', '03-start'],
		steps: [
			{ step: '00-central-help', exitCode: 0, signal: null, passed: true, detail: 'ok' },
			{ step: '02-init-first', exitCode: 0, signal: null, passed: true, detail: 'ok' },
		],
		unexpectedError: 'ENOENT reading config',
		startedByScript: false,
		stoppedSuccessfully: false,
		cleanupStop: null,
		routerDiffs: [],
	});
	expect(failures.join('\n')).toContain('Unexpected error: ENOENT reading config');
	expect(failures.join('\n')).toContain('Required step did not run: 03-start');
});

it('detects any Router PID, start time, listener, or folder change', (): void => {
	const baseline = makeSnapshot();
	expect(diffRouterSnapshots(baseline, makeSnapshot())).toEqual([]);

	const [firstProcess, secondProcess] = baseline.processes;
	const [firstFolder] = baseline.folders;
	if (firstProcess === undefined || secondProcess === undefined || firstFolder === undefined) {
		throw new Error('Fixture snapshot missing expected entries.');
	}

	const restarted: RouterSnapshot = {
		...baseline,
		processes: [{ ...firstProcess, lstart: 'Tue Dec 2 10:05:00 2026' }, secondProcess],
	};
	expect(diffRouterSnapshots(baseline, restarted).join('\n')).toContain('Router process changed');

	const listenerChanged: RouterSnapshot = {
		...baseline,
		listeners: baseline.listeners.map((entry) =>
			entry.port === 28741 ? { ...entry, pids: [9999] } : entry,
		),
	};
	expect(diffRouterSnapshots(baseline, listenerChanged).join('\n')).toContain(
		'Reserved port 28741 listeners changed',
	);

	const folderChanged: RouterSnapshot = {
		...baseline,
		folders: [{ ...firstFolder, mtimeMs: 1796057999000 }],
	};
	expect(diffRouterSnapshots(baseline, folderChanged).join('\n')).toContain(
		'Router folder metadata changed',
	);
});

it('validates running and stopped status contracts and fails on unowned or mismatched state', (): void => {
	const running = makeRunningStatus();
	expect(validateRunningStatus(running, topology)).toEqual([]);

	const unowned: PairStatusOutput = {
		...running,
		jobs: running.jobs.map((job) =>
			job.kind === 'loaded' && job.label.endsWith('.central') ? { ...job, owned: false } : job,
		),
	};
	expect(validateRunningStatus(unowned, topology).join('\n')).toContain('owned=true');

	const foreignServe = pairStatusOutputSchema.parse({
		...running,
		https: [
			{ kind: 'foreign', port: 443, targets: ['http://127.0.0.1:9999'] },
			{ kind: 'own', port: 8443, target: 'http://127.0.0.1:9300' },
		],
	});
	expect(validateRunningStatus(foreignServe, topology).join('\n')).toContain(
		'Expected HTTPS port 443 to be own',
	);

	const stopped: PairStatusOutput = {
		jobs: [
			{ kind: 'unloaded', label: 'dev.switchboard.pair.lab.central' },
			{ kind: 'unloaded', label: 'dev.switchboard.pair.lab.signin' },
		],
		listeners: [
			{ port: 9300, pids: [] },
			{ port: 9200, pids: [] },
		],
		https: [
			{ kind: 'unmapped', port: 443 },
			{ kind: 'unmapped', port: 8443 },
		],
		rpId: 'lab.example.ts.net',
		configHashes: running.configHashes,
	};
	expect(validateStoppedStatus(stopped, topology)).toEqual([]);
	expect(validateStoppedStatus(running, topology).length).toBeGreaterThan(0);
});

it('validates local (5-check) and remote (4-check) health outputs', (): void => {
	const localHealthy: PairHealthOutput = {
		checks: [
			{ check: 'fleet-login', kind: 'passed' },
			{ check: 'jwks', kind: 'passed' },
			{ check: 'machine-link', kind: 'passed' },
			{ check: 'web-link', kind: 'passed' },
			{ check: 'rp-id', kind: 'passed' },
		],
	};
	expect(validateHealthOutput(localHealthy, 'local')).toEqual([]);

	const remoteHealthy: PairHealthOutput = {
		checks: localHealthy.checks.filter((entry) => entry.check !== 'rp-id'),
	};
	expect(validateHealthOutput(remoteHealthy, 'remote')).toEqual([]);
	expect(validateHealthOutput(remoteHealthy, 'local').join('\n')).toContain(
		'Missing local health check "rp-id"',
	);

	const failedRemote: PairHealthOutput = {
		checks: remoteHealthy.checks.map((entry) =>
			entry.check === 'web-link'
				? {
						check: 'web-link',
						kind: 'failed',
						detail: 'Expected upgrade refusal HTTP 401, got 200.',
					}
				: entry,
		),
	};
	expect(validateHealthOutput(failedRemote, 'remote').join('\n')).toContain(
		'Health check "web-link" failed',
	);
});

it('parses CLI flags cleanly and rejects unknown options', (): void => {
	expect(
		parseScriptArgs([
			'--config',
			'/tmp/pair.jsonc',
			'--central-bin',
			'/tmp/codex-router',
			'--evidence-dir',
			'/tmp/ev',
			'--machine',
			'other.example.ts.net',
		]),
	).toEqual({
		help: false,
		configPath: '/tmp/pair.jsonc',
		centralBinPath: '/tmp/codex-router',
		evidenceDir: '/tmp/ev',
		secretsFilePath: undefined,
		machine: 'other.example.ts.net',
		httpsSignIn: undefined,
		httpsCentral: undefined,
		pairCliPath: undefined,
	});
	expect(() => parseScriptArgs(['--unknown'])).toThrow('Unknown argument');
});
