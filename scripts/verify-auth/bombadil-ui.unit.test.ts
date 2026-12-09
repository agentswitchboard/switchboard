import { describe, expect, it } from 'vitest';

import {
	classifyBombadilEnding,
	explorationSurfaceNames,
	findReachLogProblems,
	parseBombadilTraceJson,
	summarizeBombadilTrace,
	surfaceExplorationContracts,
} from '../../packages/sign-in-test-support/src/bombadil/exploration-evidence.js';
import {
	BombadilUiArgumentError,
	bombadilUiHelpText,
	defaultTimeLimitSeconds,
	parseBombadilUiArgs,
	runPlansSerially,
} from './bombadil-ui.js';

describe('parseBombadilUiArgs', () => {
	it('explores every surface on the Cloudflare harness for the default budget without the fault check', () => {
		expect(parseBombadilUiArgs([])).toEqual({
			kind: 'run',
			surfaces: explorationSurfaceNames,
			host: 'cloudflare',
			timeLimitSeconds: defaultTimeLimitSeconds,
			evidenceDir: null,
			faultCheck: false,
		});
	});

	it('reads every option it documents', () => {
		expect(
			parseBombadilUiArgs([
				'--surface',
				'approvals',
				'--host',
				'cloudflare',
				'--time-limit',
				'40',
				'--evidence-dir',
				'/tmp/bombadil-ui-proof',
				'--fault-check',
			]),
		).toEqual({
			kind: 'run',
			surfaces: ['approvals'],
			host: 'cloudflare',
			timeLimitSeconds: 40,
			evidenceDir: '/tmp/bombadil-ui-proof',
			faultCheck: true,
		});
	});

	it('answers help wherever --help appears, before judging other arguments', () => {
		expect(parseBombadilUiArgs(['--surface', 'nowhere', '--help'])).toEqual({ kind: 'help' });
		expect(parseBombadilUiArgs(['-h'])).toEqual({ kind: 'help' });
	});

	it.each([
		[['--surface', 'machines'], '--surface must be all or one of sign-in, approvals, admin'],
		[['--host', 'deno'], '--host must be cloudflare'],
		[
			['--host', 'node'],
			'--host node runs only inside Vitest (the Node harness keeps a Vitest clock): run packages/sign-in-test-support/src/bombadil/bombadil-ui-exploration.host.e2e.test.ts',
		],
		[['--time-limit', '14'], '--time-limit must be an integer between 15 and 600'],
		[['--time-limit', '601'], '--time-limit must be an integer between 15 and 600'],
		[['--time-limit', '20s'], '--time-limit must be an integer between 15 and 600'],
		[['--time-limit'], '--time-limit requires a value. See --help.'],
		[['--evidence-dir', '--fault-check'], '--evidence-dir requires a value. See --help.'],
		[['--seed', '7'], 'Unknown argument --seed. See --help.'],
	])('refuses %j', (argv, message) => {
		expect(() => parseBombadilUiArgs(argv)).toThrow(new BombadilUiArgumentError(message));
	});
});

describe('runPlansSerially', () => {
	it('starts each run only after the previous one finished, and keeps plan order', async () => {
		const plans = [
			{ surface: 'sign-in', purpose: { kind: 'green' } },
			{ surface: 'approvals', purpose: { kind: 'green' } },
			{ surface: 'admin', purpose: { kind: 'green' } },
		] as const;
		let inFlight = 0;
		let mostInFlight = 0;

		const records = await runPlansSerially(plans, async (plan) => {
			inFlight += 1;
			mostInFlight = Math.max(mostInFlight, inFlight);
			await Promise.resolve();
			inFlight -= 1;
			return plan.surface;
		});

		expect(records).toEqual(['sign-in', 'approvals', 'admin']);
		expect(mostInFlight).toBe(1);
	});
});

describe('bombadilUiHelpText', () => {
	it('names every surface with its properties, witness and known-wrong fault, and the exit codes', () => {
		for (const surface of explorationSurfaceNames) {
			const contract = surfaceExplorationContracts[surface];
			expect(bombadilUiHelpText).toContain(`  ${surface}`);
			for (const property of contract.properties) expect(bombadilUiHelpText).toContain(property);
			expect(bombadilUiHelpText).toContain(contract.witnessProperty);
			if (contract.fault !== null) {
				expect(bombadilUiHelpText).toContain(
					`?fault=${contract.fault.name} must violate ${contract.fault.expectedProperty}`,
				);
			}
		}
		expect(bombadilUiHelpText).toContain('Exit codes: 0 every run passed; 1 ');
	});
});

describe('classifyBombadilEnding', () => {
	it.each([
		['Test finished after time limit!', { kind: 'time-limit' }],
		['Test finished, finding 1 violation!', { kind: 'violations', violationCount: 1 }],
		['Test finished, finding 3 violations!', { kind: 'violations', violationCount: 3 }],
		['Test finished!', { kind: 'finished-otherwise', line: 'Test finished!' }],
		['Test stopped', { kind: 'stopped' }],
		['Test was interrupted', { kind: 'interrupted' }],
		['Error: failed to locate chromium/chrome executable', { kind: 'missing' }],
	])('reads Bombadil 0.8.1 line %j', (line, ending) => {
		expect(
			classifyBombadilEnding(`Starting browser\n\n${line}\n\nInspect the test results`),
		).toEqual(ending);
	});

	it('ignores the phrase when it is not at the start of a line', () => {
		expect(classifyBombadilEnding('note: Test finished after time limit!')).toEqual({
			kind: 'missing',
		});
	});
});

/** Two states shaped as `bombadil trace --json` 0.8.1 prints them, reduced to the read fields. */
const traceStates = [
	{
		index: 0,
		metadata: {
			timestamp: 1,
			action: null,
			state: { url: 'about:blank' },
			snapshots: [{ index: 5, name: 'witnessProgress', value: { decisionRecorded: false } }],
			violations: [],
		},
		payload_bytes: 10,
	},
	{
		index: 1,
		metadata: {
			timestamp: 2,
			action: { Click: { fingerprint: { tag: 'button' }, point: { x: 1, y: 2 } } },
			state: { url: 'http://127.0.0.1:4100/?fault=wrong-count' },
			snapshots: [{ index: 5, name: 'witnessProgress', value: { decisionRecorded: true } }],
			violations: [{ name: 'tabCountConservation', violation: { Always: {} } }],
		},
		payload_bytes: 10,
	},
	{
		index: 2,
		metadata: {
			timestamp: 3,
			action: 'Back',
			state: { url: 'https://challenges.example.invalid/turnstile' },
			snapshots: [],
			violations: [{ name: 'tabCountConservation', violation: { Always: {} } }],
		},
		payload_bytes: 10,
	},
];

describe('parseBombadilTraceJson and summarizeBombadilTrace', () => {
	it('counts states and actions, first witness and violation states, and pages off the loopback origin', () => {
		const text = `${traceStates.map((state) => JSON.stringify(state)).join('\n')}\n`;

		const summary = summarizeBombadilTrace(parseBombadilTraceJson(text), 'http://127.0.0.1:4100');

		expect(summary).toEqual({
			sampledStates: 3,
			actionsTaken: 2,
			witnessStepFirstSeen: { decisionRecorded: 1 },
			violationFirstSeen: { tabCountConservation: 1 },
			offOriginUrls: ['https://challenges.example.invalid/turnstile'],
		});
	});

	it('refuses a malformed trace line instead of skipping it', () => {
		const text = `${JSON.stringify(traceStates[0])}\n{"index":1,"metadata":{}}\n`;

		expect(() => parseBombadilTraceJson(text)).toThrow();
	});
});

describe('findReachLogProblems', () => {
	const origin = 'http://127.0.0.1:4100';
	const served = { method: 'GET', path: '/', host: '127.0.0.1:4100', status: 200 };

	it('reports a request that named another host, whatever its status', () => {
		const foreign = { ...served, host: 'challenges.cloudflare.com' };

		expect(
			findReachLogProblems({
				requests: [served, foreign],
				loopbackOrigin: origin,
				judgeStatuses: false,
			}),
		).toEqual([{ request: foreign, reason: 'foreign-host' }]);
	});

	it('reports an error status only where the target answers every request it was built for', () => {
		const missing = { ...served, path: '/favicon.ico', status: 404 };

		expect(
			findReachLogProblems({
				requests: [served, missing],
				loopbackOrigin: origin,
				judgeStatuses: true,
			}),
		).toEqual([{ request: missing, reason: 'error-status' }]);
		expect(
			findReachLogProblems({
				requests: [served, missing],
				loopbackOrigin: origin,
				judgeStatuses: false,
			}),
		).toEqual([]);
	});
});
