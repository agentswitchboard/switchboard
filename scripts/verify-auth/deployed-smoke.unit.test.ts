import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';

import {
	extractSignInAssetPaths,
	formatDeployedSmokeTable,
	normalizeSmokeOrigin,
	parseCspDirectives,
	parseDeployedSmokeArgs,
	runDeployedSignInSmoke,
	writeDeployedSmokeReport,
	type FetchLike,
} from './deployed-smoke';

const testOrigin = 'https://auth.staging.example.invalid';
const fixedNow = (): Date => new Date('2026-12-02T18:00:00.000Z');

const validCsp = [
	"default-src 'none'",
	"script-src 'nonce-abc123' https://challenges.cloudflare.com",
	"style-src 'self'",
	"font-src 'self'",
	"img-src 'self' data:",
	"connect-src 'self' https://challenges.cloudflare.com",
	'frame-src https://challenges.cloudflare.com',
	"base-uri 'none'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join('; ');

const validSignInHtml = [
	'<!doctype html>',
	'<html lang="en" class="dark">',
	'<head>',
	'<link rel="stylesheet" href="/assets/sign-in-a1b2c3d4.css" />',
	'</head>',
	'<body>',
	'<div id="switchboard-root"></div>',
	'<script nonce="abc123" type="module">import { mountSignInIslands } from "/assets/ceremony-island-e5f6a7b8c9d0e1f2.js"; mountSignInIslands(document);</script>',
	'</body>',
	'</html>',
].join('');

const validErrorHtml = [
	'<!doctype html>',
	'<html lang="en"><head><title>Sign-in error</title></head>',
	'<body><div id="switchboard-root"></div></body></html>',
].join('');

const validJwksBody = JSON.stringify({
	key_set_order: { restore_epoch: 0, generation: 1 },
	keys: [
		{
			kty: 'AKP',
			alg: 'ML-DSA-65',
			use: 'sig',
			kid: '01940000-0000-7000-8000-000000000001',
			pub: 'A'.repeat(2603),
		},
	],
});

interface MockRouteOverrides {
	readonly root?: () => Response;
	readonly signIn?: () => Response;
	readonly cssAsset?: () => Response;
	readonly jsAsset?: () => Response;
	readonly errorPage?: () => Response;
	readonly jwks?: () => Response;
}

function createMockFetch(overrides: MockRouteOverrides = {}): FetchLike {
	return async (input: string | URL | Request): Promise<Response> => {
		const url =
			typeof input === 'string'
				? new URL(input)
				: input instanceof URL
					? input
					: new URL(input.url);
		switch (url.pathname) {
			case '/': {
				if (overrides.root !== undefined) return overrides.root();
				return new Response(null, {
					status: 303,
					headers: {
						location: `${testOrigin}/sign-in`,
						'set-cookie': 'session=should-never-appear-in-report',
					},
				});
			}
			case '/sign-in': {
				if (overrides.signIn !== undefined) return overrides.signIn();
				return new Response(validSignInHtml, {
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': validCsp,
						'set-cookie': 'csrf=secret-cookie-value',
					},
				});
			}
			case '/assets/sign-in-a1b2c3d4.css': {
				if (overrides.cssAsset !== undefined) return overrides.cssAsset();
				return new Response('body { color: #fff; }', {
					status: 200,
					headers: { 'content-type': 'text/css; charset=utf-8' },
				});
			}
			case '/assets/ceremony-island-e5f6a7b8c9d0e1f2.js': {
				if (overrides.jsAsset !== undefined) return overrides.jsAsset();
				return new Response('export function mountSignInIslands() {}', {
					status: 200,
					headers: { 'content-type': 'text/javascript; charset=utf-8' },
				});
			}
			case '/api/auth/error': {
				if (overrides.errorPage !== undefined) return overrides.errorPage();
				return new Response(validErrorHtml, {
					status: 200,
					headers: { 'content-type': 'text/html; charset=utf-8' },
				});
			}
			case '/api/auth/jwks': {
				if (overrides.jwks !== undefined) return overrides.jwks();
				return new Response(validJwksBody, {
					status: 200,
					headers: { 'content-type': 'application/json; charset=utf-8' },
				});
			}
			default: {
				return new Response('not found', { status: 404 });
			}
		}
	};
}

it('passes all 5 read-only checks and writes a secret-free JSON report', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: `${testOrigin}/`,
		fetch: createMockFetch(),
		now: fixedNow,
	});

	expect(report.verdict).toBe('PASS');
	expect(report.origin).toBe(testOrigin);
	expect(report.timestamp).toBe('2026-12-02T18:00:00.000Z');
	expect(report.checks).toHaveLength(5);
	expect(report.checks.every((check) => check.passed)).toBe(true);
	expect(report.assets).toEqual([
		expect.objectContaining({
			path: '/assets/sign-in-a1b2c3d4.css',
			kind: 'css',
			status: 200,
			passed: true,
		}),
		expect.objectContaining({
			path: '/assets/ceremony-island-e5f6a7b8c9d0e1f2.js',
			kind: 'js',
			status: 200,
			passed: true,
		}),
	]);
	expect(report.csp.directives['font-src']).toEqual(["'self'"]);
	expect(report.csp.directives['frame-ancestors']).toEqual(["'none'"]);

	const tempDir = await mkdtemp(path.join(tmpdir(), 'deployed-smoke-unit-'));
	try {
		const reportPath = await writeDeployedSmokeReport({ report, evidenceDir: tempDir });
		const written = await readFile(reportPath, 'utf8');
		expect(written).not.toContain('should-never-appear-in-report');
		expect(written).not.toContain('secret-cookie-value');
		expect(JSON.parse(written)).toEqual(report);

		const table = formatDeployedSmokeTable(report, reportPath);
		expect(table).toContain('Deployed sign-in smoke: PASS');
		expect(table).toContain('root-redirect');
		expect(table).toContain('jwks');
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
});

it('fails root-redirect when GET / does not return HTTP 303', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			root: () => new Response('ok', { status: 200 }),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const rootCheck = report.checks.find((check) => check.name === 'root-redirect');
	expect(rootCheck?.passed).toBe(false);
	expect(rootCheck?.status).toBe(200);
	expect(rootCheck?.detail).toContain('Expected HTTP 303');
});

it('fails root-redirect when Location does not resolve to /sign-in on the same origin', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			root: () =>
				new Response(null, {
					status: 303,
					headers: { location: 'https://other.example.invalid/sign-in' },
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const rootCheck = report.checks.find((check) => check.name === 'root-redirect');
	expect(rootCheck?.passed).toBe(false);
	expect(rootCheck?.detail).toContain('Expected Location resolving to');
});

it("fails sign-in-page-and-csp when font-src does not include 'self'", async (): Promise<void> => {
	const cspWithoutFontSelf = validCsp.replace("font-src 'self'", "font-src 'none'");
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			signIn: () =>
				new Response(validSignInHtml, {
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': cspWithoutFontSelf,
					},
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const pageCheck = report.checks.find((check) => check.name === 'sign-in-page-and-csp');
	expect(pageCheck?.passed).toBe(false);
	expect(pageCheck?.detail).toContain("font-src must include 'self'");
});

it("fails sign-in-page-and-csp when script-src allows 'unsafe-inline'", async (): Promise<void> => {
	const unsafeCsp = validCsp.replace(
		"script-src 'nonce-abc123' https://challenges.cloudflare.com",
		"script-src 'unsafe-inline' https://challenges.cloudflare.com",
	);
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			signIn: () =>
				new Response(validSignInHtml, {
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': unsafeCsp,
					},
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const pageCheck = report.checks.find((check) => check.name === 'sign-in-page-and-csp');
	expect(pageCheck?.passed).toBe(false);
	expect(pageCheck?.detail).toContain("script-src must not allow 'unsafe-inline'");
});

it('fails sign-in-page-and-csp and sign-in-assets when CSS or JS references are missing', async (): Promise<void> => {
	const htmlWithoutAssets = '<!doctype html><html><head></head><body>No assets</body></html>';
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			signIn: () =>
				new Response(htmlWithoutAssets, {
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': validCsp,
					},
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const pageCheck = report.checks.find((check) => check.name === 'sign-in-page-and-csp');
	const assetsCheck = report.checks.find((check) => check.name === 'sign-in-assets');
	expect(pageCheck?.passed).toBe(false);
	expect(pageCheck?.detail).toContain('sign-in-*.css');
	expect(pageCheck?.detail).toContain('ceremony-island-*.js');
	expect(assetsCheck?.passed).toBe(false);
});

it('fails sign-in-assets when the referenced CSS asset returns 404', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			cssAsset: () => new Response('missing', { status: 404 }),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const assetsCheck = report.checks.find((check) => check.name === 'sign-in-assets');
	expect(assetsCheck?.passed).toBe(false);
	expect(assetsCheck?.status).toBe(404);
	expect(assetsCheck?.detail).toContain('/assets/sign-in-a1b2c3d4.css');
});

it('fails sign-in-assets when the referenced JS asset returns 404', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			jsAsset: () => new Response('missing', { status: 404 }),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const assetsCheck = report.checks.find((check) => check.name === 'sign-in-assets');
	expect(assetsCheck?.passed).toBe(false);
	expect(assetsCheck?.status).toBe(404);
	expect(assetsCheck?.detail).toContain('/assets/ceremony-island-e5f6a7b8c9d0e1f2.js');
});

it('fails error-surface when /api/auth/error returns JSON instead of HTML', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			errorPage: () =>
				new Response(JSON.stringify({ error: 'bad_request' }), {
					status: 200,
					headers: { 'content-type': 'application/json; charset=utf-8' },
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const errorCheck = report.checks.find((check) => check.name === 'error-surface');
	expect(errorCheck?.passed).toBe(false);
	expect(errorCheck?.detail).toContain('text/html');
	expect(errorCheck?.detail).toContain('raw JSON');
});

it('fails jwks when /api/auth/jwks returns an empty keys array', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			jwks: () =>
				new Response(JSON.stringify({ keys: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json; charset=utf-8' },
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const jwksCheck = report.checks.find((check) => check.name === 'jwks');
	expect(jwksCheck?.passed).toBe(false);
	expect(jwksCheck?.detail).toContain('non-empty keys array');
});

it('fails jwks when /api/auth/jwks returns a non-200 status', async (): Promise<void> => {
	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			jwks: () =>
				new Response(JSON.stringify({ error: 'unavailable' }), {
					status: 503,
					headers: { 'content-type': 'application/json' },
				}),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const jwksCheck = report.checks.find((check) => check.name === 'jwks');
	expect(jwksCheck?.passed).toBe(false);
	expect(jwksCheck?.status).toBe(503);
	expect(jwksCheck?.detail).toContain('expected HTTP 200, received 503');
});

it('validates CLI arguments and rejects invalid --origin values', (): void => {
	expect(parseDeployedSmokeArgs(['--help'])).toEqual({ kind: 'help' });
	expect(
		parseDeployedSmokeArgs([
			'--origin',
			'https://auth.example.invalid/',
			'--evidence-dir',
			'/tmp/evidence',
			'--timeout-ms',
			'5000',
		]),
	).toEqual({
		kind: 'run',
		origin: 'https://auth.example.invalid',
		evidenceDir: '/tmp/evidence',
		timeoutMs: 5000,
	});

	expect(() => parseDeployedSmokeArgs([])).toThrow('Missing required flag --origin');
	expect(() => normalizeSmokeOrigin('ftp://auth.example.invalid')).toThrow('http: or https:');
	expect(() => normalizeSmokeOrigin('not-a-url')).toThrow('Invalid --origin URL');
	expect(() => normalizeSmokeOrigin('https://auth.example.invalid/sign-in')).toThrow(
		'without path, query, or hash',
	);
	expect(() => normalizeSmokeOrigin('https://user:pass@auth.example.invalid')).toThrow(
		'embedded credentials',
	);
	expect(() => parseDeployedSmokeArgs(['--origin', testOrigin, '--timeout-ms', '0'])).toThrow(
		'positive integer',
	);
});

it('parses CSP directives and deduplicates extracted sign-in asset paths', (): void => {
	const directives = parseCspDirectives(
		"default-src 'none'; SCRIPT-SRC 'nonce-1'; script-src 'unsafe-inline'; font-src 'self'",
	);
	expect(directives['default-src']).toEqual(["'none'"]);
	expect(directives['script-src']).toEqual(["'nonce-1'"]);
	expect(directives['font-src']).toEqual(["'self'"]);

	const extracted = extractSignInAssetPaths(
		`<link href="/assets/sign-in-1234abcd.css"><link href="/assets/sign-in-1234abcd.css"><script>import "/assets/ceremony-island-5678ef010234abcd.js"; import "/assets/ceremony-island-5678ef010234abcd.js";</script>`,
	);
	expect(extracted).toEqual({
		cssPaths: ['/assets/sign-in-1234abcd.css'],
		jsPaths: ['/assets/ceremony-island-5678ef010234abcd.js'],
	});
});

it('rejects malformed fingerprints and JS entries for other routes', async (): Promise<void> => {
	expect(
		extractSignInAssetPaths(
			`<link href="/assets/sign-in-.css"><link href="/assets/sign-in-foo.css"><script>import "/assets/ceremony-island-bar.js"; import "/assets/ceremony-island-5678ef01.js"; import "/assets/me-island-5678ef010234abcd.js";</script>`,
		),
	).toEqual({
		cssPaths: [],
		jsPaths: [],
	});

	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: createMockFetch({
			signIn: () =>
				new Response(
					validSignInHtml
						.replace('/assets/sign-in-a1b2c3d4.css', '/assets/sign-in-foo.css')
						.replace(
							'/assets/ceremony-island-e5f6a7b8c9d0e1f2.js',
							'/assets/ceremony-island-bar.js',
						),
					{
						status: 200,
						headers: {
							'content-type': 'text/html; charset=utf-8',
							'content-security-policy': validCsp,
						},
					},
				),
		}),
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	const pageCheck = report.checks.find((check) => check.name === 'sign-in-page-and-csp');
	expect(pageCheck?.passed).toBe(false);
	expect(pageCheck?.detail).toContain('sign-in-*.css');
	expect(pageCheck?.detail).toContain('ceremony-island-*.js');
});

it.each(["'unsafe-eval'", '*', 'https:', 'http:'])(
	'fails sign-in-page-and-csp when script-src allows %s',
	async (forbiddenToken): Promise<void> => {
		const weakenedCsp = validCsp.replace(
			"script-src 'nonce-abc123' https://challenges.cloudflare.com",
			`script-src 'nonce-abc123' ${forbiddenToken} https://challenges.cloudflare.com`,
		);
		const report = await runDeployedSignInSmoke({
			origin: testOrigin,
			fetch: createMockFetch({
				signIn: () =>
					new Response(validSignInHtml, {
						status: 200,
						headers: {
							'content-type': 'text/html; charset=utf-8',
							'content-security-policy': weakenedCsp,
						},
					}),
			}),
			now: fixedNow,
		});

		expect(report.verdict).toBe('FAIL');
		const pageCheck = report.checks.find((check) => check.name === 'sign-in-page-and-csp');
		expect(pageCheck?.passed).toBe(false);
		expect(pageCheck?.detail).toContain(`script-src must not allow ${forbiddenToken}`);
	},
);

it('fails closed on foreign protocol-relative asset URLs without calling fetch for the foreign origin', async (): Promise<void> => {
	const requestedUrls: string[] = [];
	const baseFetch = createMockFetch({
		signIn: () =>
			new Response(
				validSignInHtml.replace(
					'/assets/sign-in-a1b2c3d4.css',
					'//evil.example/sign-in-1234abcd.css',
				),
				{
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': validCsp,
					},
				},
			),
	});
	const spyFetch: FetchLike = async (input, init) => {
		const urlString =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		requestedUrls.push(urlString);
		return await baseFetch(input, init);
	};

	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: spyFetch,
		now: fixedNow,
	});

	expect(report.verdict).toBe('FAIL');
	expect(requestedUrls.some((url) => url.includes('evil.example'))).toBe(false);
	const assetsCheck = report.checks.find((check) => check.name === 'sign-in-assets');
	expect(assetsCheck?.passed).toBe(false);
	expect(assetsCheck?.detail).toContain('https://evil.example');
	const rejectedAsset = report.assets.find(
		(asset) => asset.path === '//evil.example/sign-in-1234abcd.css',
	);
	expect(rejectedAsset?.passed).toBe(false);
	expect(rejectedAsset?.status).toBeNull();
	expect(rejectedAsset?.detail).toContain('https://evil.example');
});

it('resolves document-relative asset references against /sign-in on the target origin and passes', async (): Promise<void> => {
	const requestedUrls: string[] = [];
	const baseFetch = createMockFetch({
		signIn: () =>
			new Response(
				validSignInHtml.replace('/assets/sign-in-a1b2c3d4.css', 'assets/sign-in-1234abcd.css'),
				{
					status: 200,
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'content-security-policy': validCsp,
					},
				},
			),
	});
	const customFetch: FetchLike = async (input, init) => {
		const url =
			typeof input === 'string'
				? new URL(input)
				: input instanceof URL
					? input
					: new URL(input.url);
		requestedUrls.push(url.toString());
		if (url.origin === testOrigin && url.pathname === '/assets/sign-in-1234abcd.css') {
			return new Response('body { color: #fff; }', {
				status: 200,
				headers: { 'content-type': 'text/css; charset=utf-8' },
			});
		}
		return await baseFetch(input, init);
	};

	const report = await runDeployedSignInSmoke({
		origin: testOrigin,
		fetch: customFetch,
		now: fixedNow,
	});

	expect(report.verdict).toBe('PASS');
	expect(requestedUrls).toContain(`${testOrigin}/assets/sign-in-1234abcd.css`);
	expect(report.assets).toContainEqual(
		expect.objectContaining({
			path: 'assets/sign-in-1234abcd.css',
			kind: 'css',
			status: 200,
			passed: true,
		}),
	);
});
