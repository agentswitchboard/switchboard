import { mkdir, stat } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import type { Page } from 'playwright';

import {
	isProductionSignInIssuer,
	isStagingVerificationIssuer,
	parseStagingVerificationSecret,
	stagingVerificationOwnerSessionPath,
} from '../../packages/sign-in-core/dist/index.js';
import {
	launchPagePerformanceBrowser,
	observePagePerformance,
	writePrivatePerformanceReport,
	type PagePerformanceSample,
} from '../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.js';
import {
	buildPagePerformanceReport,
	formatPagePerformanceSummaryTable,
	formatPerformanceMarkdown,
	readPerformanceReports,
	profileSchema,
	type PagePerformanceRouteRuns,
	type PagePerformanceReport,
	type PerformanceProfile,
	type Budgets,
} from './export-local-perf-report.js';
import { exportPerformanceReports } from './page-performance-otlp.js';

export {
	buildPagePerformanceReport,
	summarizeSamples,
	evaluatePerformanceBudgets,
	formatPagePerformanceSummaryTable,
} from './export-local-perf-report.js';

const defaultRuns = 3;
const maxRuns = 50;
const defaultTimeoutMs = 30_000;
const defaultRoutes = ['/sign-in', '/api/auth/error'] as const;
const authenticatedRoutes = [
	'/approvals',
	'/organization-admin',
	'/machines',
	'/people',
	'/me',
] as const;
const reportFileName = 'page-performance-report.json';

const helpText = `Verify Switchboard sign-in: Chromium page performance.
Success: every run loads the requested page and stays within the optional JavaScript budgets.

Usage:
  pnpm verify:sign-in:perf --origin <https://...> [--runs <N>] [--evidence-dir <dir>]
                           [--timeout-ms <ms>] [--routes <csv>] [--max-js-bytes <bytes>] [--help]

  pnpm verify:sign-in:perf --from-e2e-report <path> [--markdown-summary] [--baseline <path>]

Options:
  --profile <name>      desktop (default) or mobile-wan with 4x CPU slowdown and 80 ms latency.
  --staging-secret-env <name>  Use a staging-only owner session for signed-in routes. Pass an environment variable name.
  --max-js-requests <n> Maximum JS requests in any sample on each route.
  --baseline <path>     Compare medians with a prior CLI or host report.
  --markdown-summary    Print a Markdown table for each host and profile.
  --from-e2e-report <path>  Process a saved host report without launching Chromium.
  --otlp-endpoint <url> Export metrics, traces and logs (defaults to OTEL_EXPORTER_OTLP_ENDPOINT).
  --origin <url>        Live runs require an http:// or https:// origin, without path, query, fragment, or credentials.
  --runs <N>            Cold Chromium samples per route, 1-${String(maxRuns)} (default: ${String(defaultRuns)}).
  --evidence-dir <dir>  Optional directory for ${reportFileName} (mode 0600).
  --timeout-ms <ms>     Browser launch, navigation and readiness timeout (default: ${String(defaultTimeoutMs)}).
  --routes <csv>        Comma-separated public paths on the origin (default: ${defaultRoutes.join(',')}).
  --max-js-bytes <n>    Optional maximum JavaScript transfer bytes per route in each run.
  --help                Show this help text and exit 0.

Output and safety:
  - Each navigation uses a fresh Chromium context. By default all requests are signed out.
  - Prints median and nearest-rank p95. Evidence contains numeric observations and public route names.
  - Exits 0 on PASS and 1 on FAIL, invalid arguments, or a verifier error.
`;

interface ReportOptions extends Budgets {
	readonly baseline?: string;
	readonly markdownSummary?: boolean;
	readonly otlpEndpoint?: string;
}
type PagePerformanceRunArgs = ReportOptions & {
	readonly profile: PerformanceProfile;
	readonly stagingSecretEnv?: string;
	readonly kind: 'run';
	readonly origin: string;
	readonly runs: number;
	readonly evidenceDir?: string;
	readonly timeoutMs: number;
	readonly routes: readonly string[];
};

export type ParsedPagePerformanceArgs =
	| { readonly kind: 'help' }
	| PagePerformanceRunArgs
	| (ReportOptions & { readonly kind: 'local'; readonly file: string });

class PagePerformanceArgumentError extends Error {}

function parseOrigin(value: string): string {
	const origin = value.trim();
	if (!/^https?:\/\/[^/?#\\@\s]+\/?$/iu.test(origin)) {
		throw new PagePerformanceArgumentError(
			'--origin must be an HTTP(S) origin without path, query, fragment, or credentials',
		);
	}
	try {
		return new URL(origin).origin;
	} catch {
		throw new PagePerformanceArgumentError('--origin must be a valid HTTP(S) origin');
	}
}

function parseIntegerOption(
	flag: string,
	value: string,
	minimum: number,
	maximum?: number,
): number {
	const integer = Number(value);
	if (
		!/^\d+$/u.test(value) ||
		!Number.isSafeInteger(integer) ||
		integer < minimum ||
		(maximum !== undefined && integer > maximum)
	) {
		const range =
			maximum === undefined
				? `a ${minimum === 0 ? 'nonnegative' : 'positive'} integer`
				: `an integer between ${String(minimum)} and ${String(maximum)}`;
		throw new PagePerformanceArgumentError(`${flag} must be ${range}`);
	}
	return integer;
}

function parseRoutes(value: string): readonly string[] {
	const routeOrigin = 'https://routes.invalid';
	const paths = value.split(',').map((route) => route.trim());
	for (const route of paths) {
		if (!route.startsWith('/') || route.startsWith('//') || /[?#\\\s]/u.test(route)) {
			throw new PagePerformanceArgumentError(
				'--routes requires comma-separated absolute paths on the target origin',
			);
		}
		if (new URL(route, routeOrigin).pathname !== route) {
			throw new PagePerformanceArgumentError('--routes requires canonical URL paths');
		}
	}
	return [...new Set(paths)];
}

export function parsePagePerformanceArgs(argv: readonly string[]): ParsedPagePerformanceArgs {
	if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
	let origin: string | undefined;
	let runs = defaultRuns;
	let evidenceDir: string | undefined;
	let timeoutMs = defaultTimeoutMs;
	let routes: readonly string[] = defaultRoutes;
	let maxJsBytes: number | undefined;
	let maxJsRequests: number | undefined;
	let rawOrigin: string | undefined;
	let file: string | undefined;
	let profile: PerformanceProfile | undefined;
	let stagingSecretEnv: string | undefined;
	let markdownSummary = false;
	let baseline: string | undefined;
	let otlpEndpoint: string | undefined;

	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index];
		if (flag === '--markdown-summary') {
			markdownSummary = true;
			continue;
		}
		index += 1;
		const value = argv[index];
		if (value === undefined || value.trim().length === 0 || value.startsWith('--')) {
			throw new PagePerformanceArgumentError('Every option requires a value. See --help.');
		}
		switch (flag) {
			case '--origin':
				rawOrigin = value;
				origin = parseOrigin(value);
				break;
			case '--runs':
				runs = parseIntegerOption(flag, value, 1, maxRuns);
				break;
			case '--evidence-dir':
				evidenceDir = value;
				break;
			case '--timeout-ms':
				timeoutMs = parseIntegerOption(flag, value, 1);
				break;
			case '--routes':
				routes = parseRoutes(value);
				break;
			case '--profile': {
				const selected = profileSchema.safeParse(value);
				if (!selected.success) throw new PagePerformanceArgumentError('Invalid --profile');
				profile = selected.data;
				break;
			}
			case '--max-js-requests':
				maxJsRequests = parseIntegerOption(flag, value, 0);
				break;
			case '--staging-secret-env':
				if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(value))
					throw new PagePerformanceArgumentError('Expected environment variable name');
				stagingSecretEnv = value;
				break;
			case '--from-e2e-report':
				file = value;
				break;
			case '--baseline':
				baseline = value;
				break;
			case '--otlp-endpoint':
				otlpEndpoint = value;
				break;
			case '--max-js-bytes':
				maxJsBytes = parseIntegerOption(flag, value, 0);
				break;
			default:
				throw new PagePerformanceArgumentError('Unknown argument. See --help.');
		}
	}
	const shared: ReportOptions = {
		...(maxJsBytes === undefined ? {} : { maxJsBytes }),
		...(maxJsRequests === undefined ? {} : { maxJsRequests }),
		...(baseline ? { baseline } : {}),
		...(otlpEndpoint ? { otlpEndpoint } : {}),
		...(markdownSummary ? { markdownSummary } : {}),
	};
	if (file) {
		if (
			origin ||
			stagingSecretEnv ||
			profile ||
			evidenceDir ||
			argv.includes('--routes') ||
			argv.includes('--runs') ||
			argv.includes('--timeout-ms')
		)
			throw new PagePerformanceArgumentError('Live options cannot be used with --from-e2e-report');
		return { kind: 'local', file, ...shared };
	}
	if (origin === undefined)
		throw new PagePerformanceArgumentError('Missing required flag --origin <https://...>');
	if (stagingSecretEnv) {
		if (
			rawOrigin !== origin ||
			isProductionSignInIssuer(new URL(origin)) ||
			!isStagingVerificationIssuer(origin)
		)
			throw new PagePerformanceArgumentError(
				'Staging requires a canonical non-production staging origin',
			);
		if (routes === defaultRoutes) routes = authenticatedRoutes;
		if (routes.some((route) => !authenticatedRoutes.some((allowed) => allowed === route)))
			throw new PagePerformanceArgumentError('Staging requires signed-in routes');
	}
	return {
		kind: 'run',
		...shared,
		profile: profile ?? 'desktop',
		...(stagingSecretEnv ? { stagingSecretEnv } : {}),
		origin,
		runs,
		timeoutMs,
		routes,
		...(evidenceDir === undefined ? {} : { evidenceDir }),
	};
}

function parseHttpDateHeader(rawDate: string | undefined): string | null {
	if (rawDate === undefined || rawDate.trim().length === 0) return null;
	const parsed = new Date(rawDate);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function runSequential<TItem, TResult>(
	items: readonly TItem[],
	run: (item: TItem) => Promise<TResult>,
): Promise<readonly TResult[]> {
	return items.reduce<Promise<readonly TResult[]>>(
		async (pending, item) => [...(await pending), await run(item)],
		Promise.resolve([]),
	);
}

export function builtInRouteObservationOptions(
	route: string,
	timeoutMs: number,
): {
	readonly settlePage?: (page: Page) => Promise<void>;
	readonly minJsRequests?: number;
} {
	switch (route) {
		case '/sign-in':
			return {
				settlePage: (page): Promise<void> =>
					page
						.locator('[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]')
						.waitFor({ timeout: timeoutMs }),
				minJsRequests: 1,
			};
		case '/api/auth/error':
			return {
				settlePage: (page): Promise<void> =>
					page
						.locator('[data-sign-in-island-mounted] [data-sb-view="auth-error"]')
						.waitFor({ timeout: timeoutMs }),
				minJsRequests: 1,
			};
		default:
			return {};
	}
}

// The staging entry rejects browser Fetch Metadata and redirects must never receive the bearer.
async function stagingSessionCookie(
	origin: string,
	envName: string,
): Promise<{ name: string; value: string; url: string; httpOnly: boolean; secure: boolean }> {
	const parsed = parseStagingVerificationSecret(process.env[envName]);
	if (
		parsed.kind !== 'configured' ||
		!isStagingVerificationIssuer(origin) ||
		isProductionSignInIssuer(new URL(origin))
	)
		throw new PagePerformanceArgumentError('Invalid staging configuration');
	const secure = origin.startsWith('https:');
	const request = secure ? requestHttps : requestHttp;
	return new Promise((resolve, reject) => {
		const outgoing = request(
			origin + stagingVerificationOwnerSessionPath,
			{
				method: 'POST',
				agent: false,
				signal: AbortSignal.timeout(5000),
				headers: { authorization: 'Bearer ' + parsed.secret, 'content-type': 'application/json' },
			},
			(response) => {
				response.resume();
				const cookies = response.headers['set-cookie']?.filter((line) =>
					/^(?:__Secure-)?better-auth[.-]session_token=/u.test(line),
				);
				const pair = cookies?.[0]?.split(';')[0];
				const separator = pair?.indexOf('=') ?? -1;
				if (
					response.statusCode !== 200 ||
					cookies?.length !== 1 ||
					!pair ||
					separator < 1 ||
					!pair.slice(separator + 1)
				) {
					reject(new Error('Staging session unavailable'));
					return;
				}
				resolve({
					name: pair.slice(0, separator),
					value: pair.slice(separator + 1),
					url: origin,
					httpOnly: true,
					secure,
				});
			},
		);
		outgoing.once('error', reject);
		outgoing.end('{}');
	});
}

export function samplingProfile(profile: PerformanceProfile): {
	readonly viewport?: { width: number; height: number };
	readonly networkProfile?: {
		latencyMs: number;
		downloadBytesPerSec: number;
		uploadBytesPerSec: number;
		cpuThrottleRate: number;
	};
} {
	return profile === 'mobile-wan'
		? {
				viewport: { width: 393, height: 852 },
				networkProfile: {
					latencyMs: 80,
					downloadBytesPerSec: 1_250_000,
					uploadBytesPerSec: 250_000,
					cpuThrottleRate: 4,
				},
			}
		: {};
}

async function runPagePerformance(options: PagePerformanceRunArgs): Promise<PagePerformanceReport> {
	const cookie = options.stagingSecretEnv
		? await stagingSessionCookie(options.origin, options.stagingSecretEnv)
		: undefined;
	const profile = samplingProfile(options.profile);
	const browser = await launchPagePerformanceBrowser(options.timeoutMs);
	let observedServerTimestamp: string | null = null;
	let routes: readonly PagePerformanceRouteRuns[];
	try {
		const runIndexes = Array.from({ length: options.runs }, (_, index) => index);
		routes = await runSequential(
			options.routes,
			async (route): Promise<PagePerformanceRouteRuns> => {
				const routeOptions = builtInRouteObservationOptions(route, options.timeoutMs);
				const samples = await runSequential(
					runIndexes,
					async (): Promise<PagePerformanceSample> => {
						const context = await browser.newContext({
							serviceWorkers: 'block',
							...(profile.viewport ? { viewport: profile.viewport } : {}),
						});
						try {
							if (cookie) await context.addCookies([cookie]);
							const page = await context.newPage();
							page.setDefaultTimeout(options.timeoutMs);
							page.on('response', (response): void => {
								if (observedServerTimestamp === null) {
									observedServerTimestamp = parseHttpDateHeader(response.headers()['date']);
								}
							});
							return await observePagePerformance({
								page,
								origin: options.origin,
								route,
								timeoutMs: options.timeoutMs,
								...routeOptions,
								...(profile.networkProfile ? { networkProfile: profile.networkProfile } : {}),
								...(cookie
									? {
											minJsRequests: 1,
											usefulSelector: '[data-sb-first-content]',
											settlePage: async (): Promise<void> => {
												await page
													.locator('[data-sign-in-island-mounted] [data-sb-first-content]')
													.first()
													.waitFor({ state: 'attached', timeout: options.timeoutMs });
											},
										}
									: {}),
							});
						} finally {
							await context.close();
						}
					},
				);
				return { route, samples };
			},
		);
	} finally {
		await browser.close();
	}
	return buildPagePerformanceReport({
		origin: options.origin,
		timestamp:
			observedServerTimestamp ??
			(options.evidenceDir
				? new Date((await stat(options.evidenceDir)).mtimeMs).toISOString()
				: 'unavailable'),
		profile: options.profile,
		mode: cookie ? 'staging-authenticated' : 'signed-out',
		...(options.maxJsRequests === undefined ? {} : { maxJsRequests: options.maxJsRequests }),
		routes,
		...(options.maxJsBytes === undefined ? {} : { maxJsBytes: options.maxJsBytes }),
	});
}

async function main(): Promise<void> {
	try {
		const options = parsePagePerformanceArgs(process.argv.slice(2));
		if (options.kind === 'help') {
			process.stdout.write(helpText);
			return;
		}
		if (options.kind === 'run' && options.evidenceDir)
			await mkdir(options.evidenceDir, { recursive: true, mode: 0o700 });
		const baseline = options.baseline
			? await readPerformanceReports(options.baseline, 'baseline')
			: undefined;
		const reports =
			options.kind === 'local'
				? await readPerformanceReports(options.file, 'local', options)
				: [await runPagePerformance(options)];
		for (const report of reports) {
			if (!options.markdownSummary) process.stdout.write(formatPagePerformanceSummaryTable(report));
			if (options.markdownSummary || baseline)
				process.stdout.write(formatPerformanceMarkdown(report, baseline));
			if (report.verdict === 'FAIL') process.exitCode = 1;
		}
		if (options.kind === 'run' && options.evidenceDir) {
			await writePrivatePerformanceReport(
				path.join(options.evidenceDir, reportFileName),
				JSON.stringify(reports[0], null, '\t') + '\n',
			);
			process.stdout.write('Evidence: ' + reportFileName + '\n');
		}
		const endpoint = options.otlpEndpoint ?? process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
		if (endpoint) await exportPerformanceReports(reports, endpoint);
	} catch (error) {
		const detail =
			error instanceof PagePerformanceArgumentError
				? error.message
				: 'Could not complete Chromium sampling or write evidence.';
		process.stderr.write(`page-performance error: ${detail}\n`);
		process.exitCode = 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
