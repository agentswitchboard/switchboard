import { expect, it } from 'vitest';

import {
	journeyNames,
	viewportProfiles,
} from '../../packages/sign-in-test-support/src/ui-taste/ui-taste-contracts.js';
import {
	classifyLaunchError,
	UiTastePrerequisiteError,
} from '../../packages/sign-in-test-support/src/ui-taste/ui-taste-runner.js';
import { parseStoryboardArgs, storyboardHelp } from './ui-flow-storyboard.js';

it('defaults to all six journeys across four Chromium sizes and supports both engines', () => {
	expect(parseStoryboardArgs([])).toEqual({
		kind: 'run',
		options: {
			engines: ['chromium'],
			journeys: journeyNames,
			viewportProfiles,
			host: 'cloudflare',
			timeoutMs: 30000,
			evidenceDir: null,
		},
	});
	expect(parseStoryboardArgs(['--engine', 'both'])).toMatchObject({
		options: { engines: ['chromium', 'webkit'] },
	});
});
it('selects one case and a private evidence directory', () => {
	expect(
		parseStoryboardArgs([
			'--host',
			'cloudflare',
			'--journey',
			'sign-in-landing',
			'--engine',
			'webkit',
			'--viewport',
			'phone-portrait',
			'--timeout-ms',
			'42000',
			'--evidence-dir',
			'private',
		]),
	).toEqual({
		kind: 'run',
		options: {
			engines: ['webkit'],
			journeys: ['sign-in-landing'],
			viewportProfiles: ['phone-portrait'],
			host: 'cloudflare',
			timeoutMs: 42000,
			evidenceDir: 'private',
		},
	});
});
it('gives setup and cleanup instructions without starting a browser', () => {
	expect(parseStoryboardArgs(['--help'])).toEqual({ kind: 'help' });
	for (const label of [
		...journeyNames,
		...viewportProfiles,
		'--engine',
		'--timeout-ms',
		'--evidence-dir',
		'playwright install webkit',
		'storyboard-index.html',
		'ui-taste-report.json',
		'Exit 0',
	])
		expect(storyboardHelp).toContain(label);
});
it('points the Node host at the clock-controlled test', () => {
	expect(() => parseStoryboardArgs(['--host', 'node'])).toThrow(
		'packages/sign-in-test-support/src/ui-taste/ui-flow-storyboard.host.e2e.test.ts',
	);
});
it.each([
	['--engine', 'firefox'],
	['--viewport', 'tablet'],
	['--journey', 'missing'],
	['--host', 'remote'],
	['--evidence-dir', ' '],
	['--timeout-ms', '0'],
	['--timeout-ms', '2s'],
	['--timeout-ms', '1.1'],
	['--bad', 'flag'],
])('refuses %s %s', (flag, value) => {
	expect(() => parseStoryboardArgs([flag, value])).toThrow();
});
it('only diagnoses a missing WebKit executable for the WebKit launch', () => {
	const missing = new Error("browserType.launch: Executable doesn't exist at webkit/pw_run.sh");
	const failure = classifyLaunchError('webkit', missing);
	expect(failure).toBeInstanceOf(UiTastePrerequisiteError);
	expect(failure).toMatchObject({ message: expect.stringContaining('playwright install webkit') });
	expect(classifyLaunchError('chromium', missing)).toBe(missing);
	const denied = new Error('browserType.launch: Permission denied');
	expect(classifyLaunchError('webkit', denied)).toBe(denied);
});
