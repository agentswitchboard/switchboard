import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import {
	engines,
	journeyNames,
	viewportProfiles,
} from '../../packages/sign-in-test-support/src/ui-taste/ui-taste-contracts.js';
import type { StoryboardOptions } from '../../packages/sign-in-test-support/src/ui-taste/ui-taste-runner.js';

export const storyboardHelp = `Capture four frames per Switchboard journey and measure layout, scrolling and motion.
Usage: pnpm verify:sign-in:ui-taste [options]
  --engine <chromium|webkit|both> (default chromium, with 4× CPU slowdown on Chromium)
  --viewport <all|${viewportProfiles.join('|')}> (default all)
  --journey <all|${journeyNames.join('|')}> (default all)
  --host cloudflare (local workerd + D1)
  --timeout-ms <ms> (positive integer per journey and browser launch, default 30000)
  --evidence-dir <dir> (new or empty private directory, default a fresh system temp directory)
  --help
Run pnpm build first. Install WebKit with pnpm exec playwright install webkit.
Keep storyboard-index.html, ui-taste-report.json and the PNGs private. Remove the evidence
directory after review. Mobile WebKit emulation cannot observe native touch scroll traps.
Exit 0 for passing measurements, 1 for a failure, bad arguments or missing prerequisite.
`;

export function parseStoryboardArgs(
	argv: readonly string[],
): { kind: 'help' } | { kind: 'run'; options: StoryboardOptions } {
	if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
	const { values } = parseArgs({
		args: [...argv],
		options: {
			engine: { type: 'string', default: 'chromium' },
			viewport: { type: 'string', default: 'all' },
			journey: { type: 'string', default: 'all' },
			host: { type: 'string', default: 'cloudflare' },
			'timeout-ms': { type: 'string', default: '30000' },
			'evidence-dir': { type: 'string' },
		},
	});
	if (values.host === 'node')
		throw new Error(
			'--host node requires Vitest. Run SIGN_IN_TEST_HOST=node pnpm test:e2e:host packages/sign-in-test-support/src/ui-taste/ui-flow-storyboard.host.e2e.test.ts',
		);
	if (values.host !== 'cloudflare') throw new Error('--host must be cloudflare');
	const timeoutMs = Number(values['timeout-ms']);
	if (
		!/^\d+$/u.test(values['timeout-ms']) ||
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs < 1 ||
		timeoutMs > 2147483647
	)
		throw new Error('Invalid --timeout-ms');
	if (values['evidence-dir']?.trim() === '') throw new Error('Invalid --evidence-dir');
	return {
		kind: 'run',
		options: {
			host: values.host,
			timeoutMs,
			evidenceDir: values['evidence-dir'] ?? null,
			engines: values.engine === 'both' ? engines : [z.enum(engines).parse(values.engine)],
			viewportProfiles:
				values.viewport === 'all'
					? viewportProfiles
					: [z.enum(viewportProfiles).parse(values.viewport)],
			journeys:
				values.journey === 'all' ? journeyNames : [z.enum(journeyNames).parse(values.journey)],
		},
	};
}

async function main(): Promise<void> {
	try {
		const args = parseStoryboardArgs(process.argv.slice(2));
		if (args.kind === 'help') {
			process.stdout.write(storyboardHelp);
			return;
		}
		const { runStoryboard } =
			await import('../../packages/sign-in-test-support/src/ui-taste/ui-taste-runner.js');
		const { report, evidenceDir } = await runStoryboard(args.options);
		process.stdout.write(
			`Storyboard ${report.verdict} · ${String(report.journeys.length)} journeys\nEvidence: ${evidenceDir}\n`,
		);
		if (report.verdict === 'FAIL') process.exitCode = 1;
	} catch (error) {
		process.stderr.write(
			`Storyboard failed: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	}
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
