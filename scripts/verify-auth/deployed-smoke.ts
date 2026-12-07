/** Read-only post-deploy HTTP smoke verifier for a deployed Switchboard sign-in origin. Use --help.
 * Input: --origin <https://...> [--evidence-dir <dir>] [--timeout-ms <ms>] [--help].
 * Run from the repository root: pnpm verify:sign-in:deployed --origin <https://...>
 * Checks 5 public read-only GET surfaces (/, /sign-in + CSP, referenced hashed CSS/JS assets, /api/auth/error, /api/auth/jwks), writes deployed-smoke-report.json to --evidence-dir (never cookies or secrets), prints a concise summary table, and exits 0 on PASS or 1 on FAIL.
 */
import { chmod, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

export type SmokeCheckName =
	| 'root-redirect'
	| 'sign-in-page-and-csp'
	| 'sign-in-assets'
	| 'error-surface'
	| 'jwks';

export interface SmokeCheckResult {
	readonly name: SmokeCheckName;
	readonly passed: boolean;
	readonly status: number | null;
	readonly detail: string;
}

export interface FetchedAssetObservation {
	readonly path: string;
	readonly kind: 'css' | 'js';
	readonly status: number | null;
	readonly contentType: string | null;
	readonly byteCount: number;
	readonly passed: boolean;
	readonly detail: string;
}

export interface CspObservation {
	readonly raw: string | null;
	readonly directives: Readonly<Record<string, readonly string[]>>;
}

export interface DeployedSignInSmokeReport {
	readonly origin: string;
	readonly timestamp: string;
	readonly verdict: 'PASS' | 'FAIL';
	readonly checks: readonly SmokeCheckResult[];
	readonly assets: readonly FetchedAssetObservation[];
	readonly csp: CspObservation;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RunDeployedSignInSmokeOptions {
	readonly origin: string;
	readonly timeoutMs?: number;
	readonly fetch?: FetchLike;
	readonly now?: () => Date;
}

export type ParsedDeployedSmokeArgs =
	| { readonly kind: 'help' }
	| {
			readonly kind: 'run';
			readonly origin: string;
			readonly evidenceDir?: string;
			readonly timeoutMs: number;
	  };

const DEFAULT_TIMEOUT_MS = 15_000;

const jwksResponseSchema = z.object({
	keys: z
		.array(
			z.looseObject({
				kty: z.string().min(1),
				kid: z.string().min(1),
			}),
		)
		.min(1),
});

const helpText = `Verify Switchboard sign-in: read-only post-deploy HTTP smoke.
Success: all 5 read-only GET checks pass against the deployed origin (GET / -> 303 /sign-in, GET /sign-in -> 200 HTML with strict CSP and hashed CSS/JS references, every referenced CSS/JS asset -> 200 non-empty with matching content-type, GET /api/auth/error -> 200 HTML, GET /api/auth/jwks -> 200 JSON with >=1 key).

Usage:
  pnpm verify:sign-in:deployed --origin <https://...> [--evidence-dir <dir>] [--timeout-ms <ms>] [--help]

Options:
  --origin <url>        Required target origin (http:// or https://, no path, query, fragment, or credentials).
  --evidence-dir <dir>  Optional directory for deployed-smoke-report.json (default: private temp dir under os.tmpdir()).
  --timeout-ms <ms>     Per-request timeout in milliseconds (default: ${String(DEFAULT_TIMEOUT_MS)}).
  --help                Show this help text and exit 0.

Output and safety:
  - Performs only read-only HTTP GET requests; never mutates remote state or sends credentials.
  - Writes deployed-smoke-report.json (mode 0600) containing origin, timestamp, verdict, per-check results, fetched asset paths/status/byteCount, and CSP directives (never cookies or secrets).
  - Exits 0 on PASS and 1 on FAIL or invalid arguments.
`;

export function normalizeSmokeOrigin(rawOrigin: string): string {
	const trimmed = rawOrigin.trim();
	if (trimmed.length === 0) {
		throw new Error('--origin must be a non-empty http:// or https:// URL');
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`Invalid --origin URL: ${rawOrigin}`);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`--origin must use http: or https: protocol (received ${parsed.protocol})`);
	}
	if (parsed.username.length > 0 || parsed.password.length > 0) {
		throw new Error('--origin must not include embedded credentials');
	}
	if (parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0) {
		throw new Error(`--origin must be an origin without path, query, or hash: ${rawOrigin}`);
	}
	return parsed.origin;
}

export function parseDeployedSmokeArgs(argv: readonly string[]): ParsedDeployedSmokeArgs {
	let rawOrigin: string | undefined;
	let evidenceDir: string | undefined;
	let timeoutMs = DEFAULT_TIMEOUT_MS;

	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (token === '--help' || token === '-h') {
			return { kind: 'help' };
		}
		if (token === '--origin') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --origin');
			}
			rawOrigin = value;
			index += 1;
			continue;
		}
		if (token === '--evidence-dir') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --evidence-dir');
			}
			evidenceDir = value;
			index += 1;
			continue;
		}
		if (token === '--timeout-ms') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new Error('Missing value for --timeout-ms');
			}
			const parsedTimeout = Number(value);
			if (!Number.isInteger(parsedTimeout) || parsedTimeout <= 0) {
				throw new Error(`--timeout-ms must be a positive integer (received ${value})`);
			}
			timeoutMs = parsedTimeout;
			index += 1;
			continue;
		}
		throw new Error(`Unknown argument: ${token ?? ''}`);
	}

	if (rawOrigin === undefined) {
		throw new Error('Missing required flag --origin <https://...>');
	}

	const origin = normalizeSmokeOrigin(rawOrigin);
	return {
		kind: 'run',
		origin,
		...(evidenceDir === undefined ? {} : { evidenceDir }),
		timeoutMs,
	};
}

export function parseCspDirectives(
	rawHeader: string | null,
): Readonly<Record<string, readonly string[]>> {
	if (rawHeader === null || rawHeader.trim().length === 0) {
		return {};
	}
	const directives: Record<string, readonly string[]> = {};
	for (const segment of rawHeader.split(';')) {
		const trimmed = segment.trim();
		if (trimmed.length === 0) {
			continue;
		}
		const parts = trimmed.split(/\s+/u).filter((part) => part.length > 0);
		const directiveName = parts[0]?.toLowerCase();
		if (directiveName === undefined) {
			continue;
		}
		// Per CSP3, duplicate directive names ignore subsequent occurrences.
		if (!(directiveName in directives)) {
			directives[directiveName] = parts.slice(1);
		}
	}
	return directives;
}

export function extractSignInAssetPaths(html: string): {
	readonly cssPaths: readonly string[];
	readonly jsPaths: readonly string[];
} {
	const cssSet = new Set<string>();
	const jsSet = new Set<string>();

	const cssPattern = /["']((?:[^"'<>\s]*\/)?sign-in-[a-f0-9]{8,}\.css)["']/gu;
	for (const match of html.matchAll(cssPattern)) {
		const captured = match[1];
		if (captured !== undefined) {
			cssSet.add(captured);
		}
	}

	const jsPattern = /["']((?:[^"'<>\s]*\/)?ceremony-island-[a-f0-9]{16}\.js)["']/gu;
	for (const match of html.matchAll(jsPattern)) {
		const captured = match[1];
		if (captured !== undefined) {
			jsSet.add(captured);
		}
	}

	return {
		cssPaths: [...cssSet],
		jsPaths: [...jsSet],
	};
}

type ResolvedAssetReference =
	| { readonly kind: 'ok'; readonly url: URL }
	| { readonly kind: 'error'; readonly detail: string };

function resolveSameOriginAssetUrl(rawRef: string, origin: string): ResolvedAssetReference {
	const targetOrigin = new URL(origin);
	const signInUrl = new URL('/sign-in', targetOrigin);
	let resolved: URL;
	try {
		resolved = new URL(rawRef, signInUrl);
	} catch {
		return { kind: 'error', detail: `Invalid asset URL reference: ${rawRef}` };
	}
	if (resolved.origin !== targetOrigin.origin) {
		return {
			kind: 'error',
			detail: `Refused foreign asset origin ${resolved.origin} (expected ${targetOrigin.origin})`,
		};
	}
	return { kind: 'ok', url: resolved };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function fetchWithTimeout(props: {
	readonly fetchFn: FetchLike;
	readonly url: string;
	readonly accept: string;
	readonly timeoutMs: number;
}): Promise<Response> {
	return await props.fetchFn(props.url, {
		method: 'GET',
		redirect: 'manual',
		headers: { accept: props.accept },
		signal: AbortSignal.timeout(props.timeoutMs),
	});
}

function parseHttpDateHeader(rawDate: string | null): string | null {
	if (rawDate === null || rawDate.trim().length === 0) {
		return null;
	}
	const parsed = new Date(rawDate);
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function checkRootRedirect(props: {
	readonly origin: string;
	readonly fetchFn: FetchLike;
	readonly timeoutMs: number;
}): Promise<SmokeCheckResult> {
	try {
		const response = await fetchWithTimeout({
			fetchFn: props.fetchFn,
			url: new URL('/', props.origin).toString(),
			accept: 'text/html',
			timeoutMs: props.timeoutMs,
		});
		const location = response.headers.get('location');
		if (response.status !== 303) {
			return {
				name: 'root-redirect',
				passed: false,
				status: response.status,
				detail: `Expected HTTP 303 from GET /, received ${String(response.status)}`,
			};
		}
		if (location === null || location.trim().length === 0) {
			return {
				name: 'root-redirect',
				passed: false,
				status: response.status,
				detail: 'HTTP 303 response from GET / is missing Location header',
			};
		}
		let resolved: URL;
		try {
			resolved = new URL(location, props.origin);
		} catch {
			return {
				name: 'root-redirect',
				passed: false,
				status: response.status,
				detail: `Invalid Location header on GET /: ${location}`,
			};
		}
		if (resolved.origin !== props.origin || resolved.pathname !== '/sign-in') {
			return {
				name: 'root-redirect',
				passed: false,
				status: response.status,
				detail: `Expected Location resolving to ${props.origin}/sign-in, received ${resolved.origin}${resolved.pathname}`,
			};
		}
		return {
			name: 'root-redirect',
			passed: true,
			status: response.status,
			detail: `303 -> ${resolved.pathname}`,
		};
	} catch (error) {
		return {
			name: 'root-redirect',
			passed: false,
			status: null,
			detail: `GET / failed: ${errorMessage(error)}`,
		};
	}
}

async function checkSignInPageAndCsp(props: {
	readonly origin: string;
	readonly fetchFn: FetchLike;
	readonly timeoutMs: number;
}): Promise<{
	readonly result: SmokeCheckResult;
	readonly csp: CspObservation;
	readonly cssPaths: readonly string[];
	readonly jsPaths: readonly string[];
}> {
	try {
		const response = await fetchWithTimeout({
			fetchFn: props.fetchFn,
			url: new URL('/sign-in', props.origin).toString(),
			accept: 'text/html',
			timeoutMs: props.timeoutMs,
		});
		const contentType = response.headers.get('content-type') ?? '';
		const rawCsp = response.headers.get('content-security-policy');
		const directives = parseCspDirectives(rawCsp);
		const csp: CspObservation = { raw: rawCsp, directives };
		const html = await response.text();
		const { cssPaths, jsPaths } = extractSignInAssetPaths(html);

		const failures: string[] = [];
		if (response.status !== 200) {
			failures.push(`expected HTTP 200, received ${String(response.status)}`);
		}
		if (!contentType.toLowerCase().includes('text/html')) {
			failures.push(`expected content-type including text/html, received "${contentType}"`);
		}
		if (rawCsp === null || rawCsp.trim().length === 0) {
			failures.push('missing content-security-policy header');
		} else {
			const defaultSrc = directives['default-src'];
			if (defaultSrc === undefined || defaultSrc.length === 0) {
				failures.push('CSP missing default-src directive');
			}
			const scriptSrc = directives['script-src'];
			if (scriptSrc === undefined || scriptSrc.length === 0) {
				failures.push('CSP missing script-src directive');
			} else {
				const forbiddenScriptTokens: readonly string[] = [
					"'unsafe-inline'",
					"'unsafe-eval'",
					'*',
					'https:',
					'http:',
				];
				for (const forbidden of forbiddenScriptTokens) {
					if (scriptSrc.some((token) => token.toLowerCase() === forbidden)) {
						failures.push(`CSP script-src must not allow ${forbidden}`);
					}
				}
			}
			const fontSrc = directives['font-src'];
			if (fontSrc === undefined || !fontSrc.some((token) => token.toLowerCase() === "'self'")) {
				failures.push("CSP font-src must include 'self'");
			}
			const frameAncestors = directives['frame-ancestors'];
			if (
				frameAncestors === undefined ||
				frameAncestors.length !== 1 ||
				frameAncestors[0]?.toLowerCase() !== "'none'"
			) {
				failures.push("CSP must enforce frame-ancestors 'none'");
			}
		}
		if (cssPaths.length === 0) {
			failures.push('HTML missing referenced sign-in-*.css stylesheet');
		}
		if (jsPaths.length === 0) {
			failures.push('HTML missing referenced ceremony-island-*.js script');
		}
		for (const rawRef of [...cssPaths, ...jsPaths]) {
			const resolved = resolveSameOriginAssetUrl(rawRef, props.origin);
			if (resolved.kind === 'error') {
				failures.push(resolved.detail);
			}
		}

		return {
			result: {
				name: 'sign-in-page-and-csp',
				passed: failures.length === 0,
				status: response.status,
				detail:
					failures.length === 0
						? `200 text/html, CSP valid, ${String(cssPaths.length)} CSS + ${String(jsPaths.length)} JS asset(s)`
						: failures.join('; '),
			},
			csp,
			cssPaths,
			jsPaths,
		};
	} catch (error) {
		return {
			result: {
				name: 'sign-in-page-and-csp',
				passed: false,
				status: null,
				detail: `GET /sign-in failed: ${errorMessage(error)}`,
			},
			csp: { raw: null, directives: {} },
			cssPaths: [],
			jsPaths: [],
		};
	}
}

async function checkSignInAssets(props: {
	readonly origin: string;
	readonly fetchFn: FetchLike;
	readonly timeoutMs: number;
	readonly cssPaths: readonly string[];
	readonly jsPaths: readonly string[];
}): Promise<{
	readonly result: SmokeCheckResult;
	readonly assets: readonly FetchedAssetObservation[];
}> {
	const targets: readonly { readonly path: string; readonly kind: 'css' | 'js' }[] = [
		...props.cssPaths.map((assetPath) => ({ path: assetPath, kind: 'css' as const })),
		...props.jsPaths.map((assetPath) => ({ path: assetPath, kind: 'js' as const })),
	];

	if (props.cssPaths.length === 0 || props.jsPaths.length === 0) {
		return {
			result: {
				name: 'sign-in-assets',
				passed: false,
				status: null,
				detail: `Missing referenced assets from /sign-in (${String(props.cssPaths.length)} CSS, ${String(props.jsPaths.length)} JS)`,
			},
			assets: [],
		};
	}

	const assets = await Promise.all(
		targets.map(async (target): Promise<FetchedAssetObservation> => {
			const expectedType = target.kind === 'css' ? 'text/css' : 'javascript';
			const accept = target.kind === 'css' ? 'text/css' : 'text/javascript, application/javascript';
			const resolved = resolveSameOriginAssetUrl(target.path, props.origin);
			if (resolved.kind === 'error') {
				return {
					path: target.path,
					kind: target.kind,
					status: null,
					contentType: null,
					byteCount: 0,
					passed: false,
					detail: resolved.detail,
				};
			}
			try {
				const response = await fetchWithTimeout({
					fetchFn: props.fetchFn,
					url: resolved.url.toString(),
					accept,
					timeoutMs: props.timeoutMs,
				});
				const contentType = response.headers.get('content-type');
				const body = await response.arrayBuffer();
				const byteCount = body.byteLength;
				const failures: string[] = [];
				if (response.status !== 200) {
					failures.push(`expected HTTP 200, received ${String(response.status)}`);
				}
				if (byteCount === 0) {
					failures.push('empty asset body');
				}
				if (contentType === null || !contentType.toLowerCase().includes(expectedType)) {
					failures.push(
						`expected content-type including ${expectedType}, received "${contentType ?? ''}"`,
					);
				}
				return {
					path: target.path,
					kind: target.kind,
					status: response.status,
					contentType,
					byteCount,
					passed: failures.length === 0,
					detail: failures.length === 0 ? `200 ${String(byteCount)} bytes` : failures.join('; '),
				};
			} catch (error) {
				return {
					path: target.path,
					kind: target.kind,
					status: null,
					contentType: null,
					byteCount: 0,
					passed: false,
					detail: `GET ${target.path} failed: ${errorMessage(error)}`,
				};
			}
		}),
	);

	const failedAssets = assets.filter((asset) => !asset.passed);
	const allStatusesOk = assets.every((asset) => asset.status === 200);
	return {
		result: {
			name: 'sign-in-assets',
			passed: failedAssets.length === 0,
			status: allStatusesOk ? 200 : (failedAssets[0]?.status ?? null),
			detail:
				failedAssets.length === 0
					? `${String(assets.length)} asset(s) returned 200 with valid content-type and body`
					: failedAssets.map((asset) => `${asset.path}: ${asset.detail}`).join('; '),
		},
		assets,
	};
}

async function checkErrorSurface(props: {
	readonly origin: string;
	readonly fetchFn: FetchLike;
	readonly timeoutMs: number;
}): Promise<SmokeCheckResult> {
	try {
		const response = await fetchWithTimeout({
			fetchFn: props.fetchFn,
			url: new URL('/api/auth/error', props.origin).toString(),
			accept: 'text/html',
			timeoutMs: props.timeoutMs,
		});
		const contentType = response.headers.get('content-type') ?? '';
		const body = await response.text();
		const trimmedBody = body.trim();
		const failures: string[] = [];

		if (response.status !== 200) {
			failures.push(`expected HTTP 200, received ${String(response.status)}`);
		}
		if (!contentType.toLowerCase().includes('text/html')) {
			failures.push(`expected content-type including text/html, received "${contentType}"`);
		}
		if (trimmedBody.length === 0) {
			failures.push('empty HTML body');
		} else if (trimmedBody.startsWith('{') || trimmedBody.startsWith('[')) {
			failures.push('received raw JSON instead of HTML document');
		} else if (!/<!doctype\s+html|<html\b/iu.test(trimmedBody)) {
			failures.push('body does not look like an HTML document');
		}

		return {
			name: 'error-surface',
			passed: failures.length === 0,
			status: response.status,
			detail:
				failures.length === 0
					? `200 text/html (${String(Buffer.byteLength(body, 'utf8'))} bytes)`
					: failures.join('; '),
		};
	} catch (error) {
		return {
			name: 'error-surface',
			passed: false,
			status: null,
			detail: `GET /api/auth/error failed: ${errorMessage(error)}`,
		};
	}
}

async function checkJwks(props: {
	readonly origin: string;
	readonly fetchFn: FetchLike;
	readonly timeoutMs: number;
}): Promise<SmokeCheckResult> {
	try {
		const response = await fetchWithTimeout({
			fetchFn: props.fetchFn,
			url: new URL('/api/auth/jwks', props.origin).toString(),
			accept: 'application/json',
			timeoutMs: props.timeoutMs,
		});
		const contentType = response.headers.get('content-type') ?? '';
		const rawBody = await response.text();
		const failures: string[] = [];

		if (response.status !== 200) {
			failures.push(`expected HTTP 200, received ${String(response.status)}`);
		}
		if (!contentType.toLowerCase().includes('application/json')) {
			failures.push(`expected content-type including application/json, received "${contentType}"`);
		}

		let keyCount = 0;
		try {
			const parsedJson: unknown = JSON.parse(rawBody);
			const validated = jwksResponseSchema.safeParse(parsedJson);
			if (!validated.success) {
				failures.push('JWKS JSON must contain a non-empty keys array with kty and kid strings');
			} else {
				keyCount = validated.data.keys.length;
			}
		} catch {
			failures.push('response body is not valid JSON');
		}

		return {
			name: 'jwks',
			passed: failures.length === 0,
			status: response.status,
			detail:
				failures.length === 0
					? `200 application/json (${String(keyCount)} key(s))`
					: failures.join('; '),
		};
	} catch (error) {
		return {
			name: 'jwks',
			passed: false,
			status: null,
			detail: `GET /api/auth/jwks failed: ${errorMessage(error)}`,
		};
	}
}

export async function runDeployedSignInSmoke(
	options: RunDeployedSignInSmokeOptions,
): Promise<DeployedSignInSmokeReport> {
	const origin = normalizeSmokeOrigin(options.origin);
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const baseFetch = options.fetch ?? globalThis.fetch;
	let observedServerTimestamp: string | null = null;
	const fetchFn: FetchLike = async (input, init) => {
		const response = await baseFetch(input, init);
		if (observedServerTimestamp === null) {
			observedServerTimestamp = parseHttpDateHeader(response.headers.get('date'));
		}
		return response;
	};

	const rootRedirect = await checkRootRedirect({ origin, fetchFn, timeoutMs });
	const signInPage = await checkSignInPageAndCsp({ origin, fetchFn, timeoutMs });
	const signInAssets = await checkSignInAssets({
		origin,
		fetchFn,
		timeoutMs,
		cssPaths: signInPage.cssPaths,
		jsPaths: signInPage.jsPaths,
	});
	const errorSurface = await checkErrorSurface({ origin, fetchFn, timeoutMs });
	const jwks = await checkJwks({ origin, fetchFn, timeoutMs });

	const checks: readonly SmokeCheckResult[] = [
		rootRedirect,
		signInPage.result,
		signInAssets.result,
		errorSurface,
		jwks,
	];

	const timestamp =
		options.now !== undefined
			? options.now().toISOString()
			: (observedServerTimestamp ?? 'unavailable');

	return {
		origin,
		timestamp,
		verdict: checks.every((check) => check.passed) ? 'PASS' : 'FAIL',
		checks,
		assets: signInAssets.assets,
		csp: signInPage.csp,
	};
}

export function formatDeployedSmokeTable(
	report: DeployedSignInSmokeReport,
	reportPath?: string,
): string {
	const nameWidth = Math.max('Check'.length, ...report.checks.map((check) => check.name.length));
	const lines = [
		`Deployed sign-in smoke: ${report.verdict} (${report.origin})`,
		`${'Check'.padEnd(nameWidth)}  Result  Status  Detail`,
		`${'-'.repeat(nameWidth)}  ------  ------  ------`,
		...report.checks.map((check) => {
			const resultLabel = check.passed ? 'PASS  ' : 'FAIL  ';
			const statusLabel = (check.status === null ? '-' : String(check.status)).padEnd(6);
			return `${check.name.padEnd(nameWidth)}  ${resultLabel}  ${statusLabel}  ${check.detail}`;
		}),
	];
	if (reportPath !== undefined) {
		lines.push(`Report: ${reportPath}`);
	}
	return `${lines.join('\n')}\n`;
}

export async function writeDeployedSmokeReport(props: {
	readonly report: DeployedSignInSmokeReport;
	readonly evidenceDir?: string;
}): Promise<string> {
	let targetDir: string;
	if (props.evidenceDir === undefined) {
		targetDir = await mkdtemp(path.join(tmpdir(), 'switchboard-deployed-smoke-'));
		await chmod(targetDir, 0o700);
	} else {
		targetDir = path.resolve(props.evidenceDir);
		await mkdir(targetDir, { recursive: true, mode: 0o700 });
	}
	const reportPath = path.join(targetDir, 'deployed-smoke-report.json');
	let reportToWrite = props.report;
	if (reportToWrite.timestamp === 'unavailable') {
		const dirStats = await stat(targetDir);
		reportToWrite = {
			...reportToWrite,
			timestamp: new Date(dirStats.mtimeMs).toISOString(),
		};
	}
	await writeFile(reportPath, `${JSON.stringify(reportToWrite, null, '\t')}\n`, {
		encoding: 'utf8',
		mode: 0o600,
	});
	await chmod(reportPath, 0o600);
	return reportPath;
}

async function main(): Promise<void> {
	try {
		const parsed = parseDeployedSmokeArgs(process.argv.slice(2));
		if (parsed.kind === 'help') {
			process.stdout.write(helpText);
			return;
		}
		const report = await runDeployedSignInSmoke({
			origin: parsed.origin,
			timeoutMs: parsed.timeoutMs,
		});
		const reportPath = await writeDeployedSmokeReport({
			report,
			...(parsed.evidenceDir === undefined ? {} : { evidenceDir: parsed.evidenceDir }),
		});
		process.stdout.write(formatDeployedSmokeTable(report, reportPath));
		if (report.verdict !== 'PASS') {
			process.exit(1);
		}
	} catch (error) {
		process.stderr.write(`deployed-smoke error: ${errorMessage(error)}\n`);
		process.exit(1);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}
