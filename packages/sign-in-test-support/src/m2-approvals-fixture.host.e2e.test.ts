import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	m2DecideCallRequestSchema,
	type M2DecideCallRequest,
} from '@agent-collaboration/switchboard-auth-ui';
import { build as esbuild } from 'esbuild';
import { chromium, type Locator } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, '../../..');
const fixtureAppEntryPath = join(currentDir, 'test-fixtures/m2-approvals-fixture-app.tsx');

interface FixtureAssets {
	readonly bundleJs: string;
	readonly stylesheetCss: string;
	readonly interFont: Buffer;
	readonly jetbrainsMonoFont: Buffer;
}

async function buildFixtureAssets(): Promise<FixtureAssets> {
	const compiled = await esbuild({
		entryPoints: [fixtureAppEntryPath],
		bundle: true,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		jsx: 'automatic',
		write: false,
	});
	const firstOutput = compiled.outputFiles[0];
	if (firstOutput === undefined) {
		throw new Error('esbuild produced no output bundle for M2 approvals fixture');
	}

	const [rawCss, interFont, jetbrainsMonoFont] = await Promise.all([
		readFile(join(repoRoot, 'packages/sign-in-core/__generated__/sign-in.css'), 'utf8'),
		readFile(join(repoRoot, 'packages/switchboard-ui/dist/fonts/inter-latin-wght-normal.woff2')),
		readFile(
			join(repoRoot, 'packages/switchboard-ui/dist/fonts/jetbrains-mono-latin-wght-normal.woff2'),
		),
	]);

	const stylesheetCss = rawCss
		.replaceAll('__SB_FONT_INTER__', '/assets/fonts/inter.woff2')
		.replaceAll('__SB_FONT_JETBRAINS_MONO__', '/assets/fonts/jetbrains-mono.woff2');

	return {
		bundleJs: firstOutput.text,
		stylesheetCss,
		interFont,
		jetbrainsMonoFont,
	};
}

function readRequestBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolveBody, rejectBody) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => {
			chunks.push(chunk);
		});
		req.on('end', () => {
			resolveBody(Buffer.concat(chunks).toString('utf8'));
		});
		req.on('error', rejectBody);
	});
}

function renderFixtureHtml(nonce: string): string {
	return [
		'<!doctype html>',
		'<html lang="en" class="dark">',
		'<head>',
		'<meta charset="utf-8" />',
		'<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />',
		'<title>Switchboard M2 Approvals Fixture</title>',
		'<link rel="stylesheet" href="/assets/fixture.css" />',
		'</head>',
		'<body class="bg-background text-foreground antialiased">',
		'<div id="switchboard-root"></div>',
		`<script nonce="${nonce}" type="module" src="/assets/fixture-app.js"></script>`,
		'</body>',
		'</html>',
	].join('');
}

function buildStrictCsp(nonce: string): string {
	return [
		"default-src 'none'",
		`script-src 'nonce-${nonce}'`,
		"style-src 'self'",
		"font-src 'self'",
		"img-src 'self' data:",
		"connect-src 'self'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
	].join('; ');
}

interface FixtureServerHandle {
	readonly origin: string;
	readonly recordedDecisions: M2DecideCallRequest[];
	readonly recordedRawWireBodies: unknown[];
	readonly resetDecisions: () => void;
	readonly close: () => Promise<void>;
}

async function startFixtureServer(assets: FixtureAssets): Promise<FixtureServerHandle> {
	const recordedDecisions: M2DecideCallRequest[] = [];
	const recordedRawWireBodies: unknown[] = [];

	const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		if (req.method === 'GET' && url.pathname === '/') {
			const nonce = randomBytes(16).toString('hex');
			res.writeHead(200, {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'content-security-policy': buildStrictCsp(nonce),
				'x-content-type-options': 'nosniff',
			});
			res.end(renderFixtureHtml(nonce));
			return;
		}
		if (req.method === 'GET' && url.pathname === '/assets/fixture.css') {
			res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
			res.end(assets.stylesheetCss);
			return;
		}
		if (req.method === 'GET' && url.pathname === '/assets/fixture-app.js') {
			res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
			res.end(assets.bundleJs);
			return;
		}
		if (req.method === 'GET' && url.pathname === '/assets/fonts/inter.woff2') {
			res.writeHead(200, { 'content-type': 'font/woff2' });
			res.end(assets.interFont);
			return;
		}
		if (req.method === 'GET' && url.pathname === '/assets/fonts/jetbrains-mono.woff2') {
			res.writeHead(200, { 'content-type': 'font/woff2' });
			res.end(assets.jetbrainsMonoFont);
			return;
		}
		if (req.method === 'POST' && url.pathname === '/api/fixture-decide') {
			const raw = await readRequestBody(req);
			let decoded: unknown;
			try {
				decoded = JSON.parse(raw);
			} catch {
				res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
				res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
				return;
			}
			const parsed = m2DecideCallRequestSchema.safeParse(decoded);
			if (!parsed.success) {
				res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
				res.end(JSON.stringify({ ok: false, issues: parsed.error.issues }));
				return;
			}
			recordedRawWireBodies.push(decoded);
			recordedDecisions.push(parsed.data);
			res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify({ ok: true }));
			return;
		}
		res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
		res.end('Not found');
	};

	const server: Server = createServer((req, res) => {
		void handleRequest(req, res).catch((error: unknown) => {
			res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
			res.end(String(error));
		});
	});

	await new Promise<void>((resolveListen) => {
		server.listen(0, '127.0.0.1', () => {
			resolveListen();
		});
	});

	const address = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('Fixture HTTP server did not bind to an IPv4 port');
	}

	return {
		origin: `http://127.0.0.1:${String(address.port)}`,
		recordedDecisions,
		recordedRawWireBodies,
		resetDecisions: (): void => {
			recordedDecisions.length = 0;
			recordedRawWireBodies.length = 0;
		},
		close: (): Promise<void> =>
			new Promise((resolveClose, rejectClose) => {
				server.close((error) => {
					if (error !== undefined) rejectClose(error);
					else resolveClose();
				});
			}),
	};
}

const VIEWPORTS = [
	{ name: 'desktop', width: 1440, height: 900, isMobile: false },
	{ name: 'phone', width: 390, height: 844, isMobile: true },
] as const;

async function expandTerminalDetails(
	card: Locator,
	status: 'expired' | 'decided',
): Promise<Locator> {
	await card.waitFor({ state: 'visible' });
	expect(await card.getAttribute('data-sb-approval-status')).toBe(status);
	const toggle = card.locator('button[aria-expanded]');
	expect(await toggle.innerText()).toContain('Details');
	expect(await toggle.isEnabled()).toBe(true);
	expect(await toggle.getAttribute('aria-expanded')).toBe('false');
	await toggle.click();
	expect(await toggle.getAttribute('aria-expanded')).toBe('true');
	await card.getByText('Decision receipt', { exact: false }).waitFor({ state: 'visible' });
	expect(await card.locator('button:not([aria-expanded]):enabled, input:enabled').count()).toBe(0);
	return toggle;
}

describe('V12 Lane C M2 Approvals Playwright fixture harness', () => {
	let fixtureServer: FixtureServerHandle | undefined;

	beforeAll(async () => {
		const assets = await buildFixtureAssets();
		fixtureServer = await startFixtureServer(assets);
	});

	afterAll(async () => {
		await fixtureServer?.close();
	});

	it.each(VIEWPORTS)(
		'renders both request kinds, enforces bot provenance and terminal locking, and dispatches zero-2FA one-tap decisions on $name ($width x $height)',
		async (viewport) => {
			if (fixtureServer === undefined) {
				throw new Error('Fixture server was not initialized');
			}
			fixtureServer.resetDecisions();

			const captureDir = process.env.M2_APPROVALS_CAPTURE_DIR;
			if (captureDir !== undefined && captureDir.length > 0) {
				await mkdir(captureDir, { recursive: true });
			}

			const browser = await chromium.launch();
			const cspViolations: string[] = [];
			const pageErrors: string[] = [];
			const consoleErrors: string[] = [];

			try {
				const context = await browser.newContext({
					viewport: { width: viewport.width, height: viewport.height },
					isMobile: viewport.isMobile,
					colorScheme: 'dark',
				});
				const page = await context.newPage();

				await page.exposeFunction('__recordCspViolation', (detail: string) => {
					cspViolations.push(detail);
				});
				await page.addInitScript(() => {
					document.addEventListener('securitypolicyviolation', (event) => {
						const recorder: unknown = Reflect.get(globalThis, '__recordCspViolation');
						if (typeof recorder === 'function') {
							Reflect.apply(recorder, undefined, [
								`${event.effectiveDirective}:${event.blockedURI}`,
							]);
						}
					});
				});

				page.on('pageerror', (error) => {
					pageErrors.push(error.message);
				});
				page.on('console', (message) => {
					if (message.type() === 'error') {
						consoleErrors.push(message.text());
					}
				});

				const response = await page.goto(fixtureServer.origin, { waitUntil: 'networkidle' });
				expect(response?.status()).toBe(200);

				await page.locator('[data-sb-frame="switchboard-shell"]').waitFor({ state: 'visible' });
				await page.locator('[data-sb-view="m2-approvals-inbox"]').waitFor({ state: 'visible' });

				const layoutMetrics = await page.evaluate(async () => {
					await document.fonts.ready;
					const loadedFonts = [...document.fonts]
						.filter((face) => face.status === 'loaded')
						.map((face) => face.family.replaceAll('"', ''));
					return {
						backgroundColor: getComputedStyle(document.body).backgroundColor,
						overflow: document.documentElement.scrollWidth > window.innerWidth,
						loadedFonts,
					};
				});

				expect(layoutMetrics.backgroundColor).toBe('rgb(28, 32, 38)');
				expect(layoutMetrics.overflow).toBe(false);
				expect(layoutMetrics.loadedFonts).toContain('Inter');
				expect(layoutMetrics.loadedFonts).toContain('JetBrains Mono');

				// Provider approval card: clean labels with aria-keyshortcuts (no raw #N prefixes) + Persistent + Not verified
				const approvalCard = page.locator('[data-sb-approval-card="apr-m2-fix-1"]');
				expect(
					await approvalCard
						.getByRole('button', { name: 'Allow once' })
						.getAttribute('aria-keyshortcuts'),
				).toBe('1');
				expect(
					await approvalCard
						.getByRole('button', { name: 'Decline' })
						.getAttribute('aria-keyshortcuts'),
				).toBe('4');
				expect(await approvalCard.getByText('#1', { exact: true }).count()).toBe(0);
				expect(await approvalCard.getByText('Persistent').isVisible()).toBe(true);
				expect(await approvalCard.getByText('Not verified').isVisible()).toBe(true);

				// Switchboard bot provenance (machineId: null) -> explicit badge, zero "null" text, no raw requestId in footer
				const questionCard = page.locator('[data-sb-approval-card="qst-m2-fix-2"]');
				expect(await questionCard.getByText('Switchboard bot').isVisible()).toBe(true);
				expect(await questionCard.locator('.lucide-cpu').count()).toBe(0);
				expect(await questionCard.innerText()).not.toMatch(/\bnull\b/u);
				expect(await questionCard.innerText()).not.toContain('qst-m2-fix-2');

				// The pre-expired approval belongs to Decided. Its only control opens read-only details.
				const terminalCard = page.locator('[data-sb-approval-card="apr-m2-fix-4"]');
				expect(await page.getByRole('tab', { name: 'Waiting (3)', selected: true }).count()).toBe(
					1,
				);
				expect(await terminalCard.count()).toBe(0);
				await page.getByRole('tab', { name: 'Decided (1)' }).click();
				await expandTerminalDetails(terminalCard, 'expired');
				expect(await terminalCard.locator('button').count()).toBe(1);
				expect(
					await terminalCard
						.getByText('wrangler deploy --env staging', { exact: true })
						.isVisible(),
				).toBe(true);
				await page.getByRole('tab', { name: 'Waiting (3)' }).click();

				if (captureDir !== undefined && captureDir.length > 0) {
					await page.screenshot({
						path: join(captureDir, `${viewport.name}-before.png`),
						fullPage: true,
					});
				}

				// One-tap decision 1: providerApproval
				await Promise.all([
					page.waitForResponse(
						(res) => res.url().endsWith('/api/fixture-decide') && res.status() === 200,
					),
					approvalCard.getByRole('button', { name: 'Allow once' }).click(),
				]);
				expect(await page.locator('[data-sb-view="step-up-confirmation"]').count()).toBe(0);
				expect(await page.locator('#step-up').count()).toBe(0);

				// One-tap decision 2: providerQuestion (fill numbered fields + submit)
				await questionCard.getByLabel('Release note').fill('Verified on Chromium');
				await questionCard
					.getByRole('group', { name: 'Notify channel' })
					.getByRole('button', { name: 'Yes' })
					.click();
				await questionCard
					.getByRole('group', { name: 'Target lane' })
					.getByRole('button', { name: 'Canary' })
					.click();
				await Promise.all([
					page.waitForResponse(
						(res) => res.url().endsWith('/api/fixture-decide') && res.status() === 200,
					),
					questionCard.getByRole('button', { name: 'Submit answer' }).click(),
				]);
				expect(await page.locator('[data-sb-view="step-up-confirmation"]').count()).toBe(0);
				expect(await page.locator('#step-up').count()).toBe(0);

				// One-tap decision 3: the Allow/Decline providerApproval
				const allowDeclineCard = page.locator('[data-sb-approval-card="apr-m2-fix-3"]');
				await Promise.all([
					page.waitForResponse(
						(res) => res.url().endsWith('/api/fixture-decide') && res.status() === 200,
					),
					allowDeclineCard.getByRole('button', { name: 'Allow', exact: true }).click(),
				]);
				expect(await page.locator('[data-sb-view="step-up-confirmation"]').count()).toBe(0);
				expect(await page.locator('#step-up').count()).toBe(0);

				// Exact raw wire JSON bodies (recorded before any stripping) and product-schema validated decisions
				const expectedDecisions: readonly M2DecideCallRequest[] = [
					{
						organizationId: 'org-staging-fixture',
						requestId: 'apr-m2-fix-1',
						operationId: 'op-fixture-1',
						answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
					},
					{
						organizationId: 'org-staging-fixture',
						requestId: 'qst-m2-fix-2',
						operationId: 'op-fixture-2',
						answer: {
							kind: 'providerQuestion',
							decision: 'submit',
							values: { '1': 'Verified on Chromium', '2': 'true', '3': '1' },
						},
					},
					{
						organizationId: 'org-staging-fixture',
						requestId: 'apr-m2-fix-3',
						operationId: 'op-fixture-3',
						answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
					},
				];
				expect(fixtureServer.recordedRawWireBodies).toEqual(expectedDecisions);
				expect(fixtureServer.recordedDecisions).toEqual(expectedDecisions);

				// Strict product-schema boundary proof: unknown top-level or answer keys return HTTP 400
				const badTopLevel = await fetch(`${fixtureServer.origin}/api/fixture-decide`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						organizationId: 'org-staging-fixture',
						requestId: 'apr-m2-fix-1',
						operationId: 'op-bad-1',
						answer: { kind: 'providerApproval', optionId: 1, effect: 'allow' },
						unknownKey: true,
					}),
				});
				expect(badTopLevel.status).toBe(400);

				const badAnswerKey = await fetch(`${fixtureServer.origin}/api/fixture-decide`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						organizationId: 'org-staging-fixture',
						requestId: 'apr-m2-fix-3',
						operationId: 'op-bad-2',
						answer: { kind: 'providerApproval', optionId: 1, effect: 'allow', unexpected: 'nope' },
					}),
				});
				expect(badAnswerKey.status).toBe(400);

				// D120: the retired unprovenCall answer is no decision at all
				const legacyUnprovenCall = await fetch(`${fixtureServer.origin}/api/fixture-decide`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						organizationId: 'org-staging-fixture',
						requestId: 'apr-m2-fix-3',
						operationId: 'op-bad-3',
						answer: { kind: 'unprovenCall', decision: 'allow' },
					}),
				});
				expect(legacyUnprovenCall.status).toBe(400);
				expect(fixtureServer.recordedRawWireBodies).toHaveLength(3);

				// Leaving Waiting ends any remaining grace periods. All four receipts are now in Decided.
				await page.getByRole('tab', { name: /^Decided \(/u }).click();
				await page.getByRole('tab', { name: 'Decided (4)', selected: true }).waitFor();

				const approvalDetails = await expandTerminalDetails(approvalCard, 'decided');
				expect(await approvalCard.locator('button').count()).toBe(1);
				await approvalDetails.click();

				const questionDetails = await expandTerminalDetails(questionCard, 'decided');
				expect(await questionCard.getByLabel('Release note').isDisabled()).toBe(true);
				expect(
					await questionCard.getByRole('button', { name: 'Yes', exact: true }).isDisabled(),
				).toBe(true);
				expect(
					await questionCard.getByRole('button', { name: 'Canary', exact: true }).isDisabled(),
				).toBe(true);
				expect(
					await questionCard
						.getByRole('button', {
							name: /^(?:Decline|Abort|Submit answer)$/u,
							includeHidden: true,
						})
						.count(),
				).toBe(0);
				await questionDetails.click();

				const allowDeclineDetails = await expandTerminalDetails(allowDeclineCard, 'decided');
				expect(await allowDeclineCard.locator('button').count()).toBe(1);
				await allowDeclineDetails.click();

				const postOverflow = await page.evaluate(
					() => document.documentElement.scrollWidth > window.innerWidth,
				);
				expect(postOverflow).toBe(false);

				if (captureDir !== undefined && captureDir.length > 0) {
					await page.evaluate(() => {
						window.scrollTo(0, 0);
					});
					await page.screenshot({
						path: join(captureDir, `${viewport.name}-after.png`),
						fullPage: true,
					});
				}

				expect(cspViolations).toEqual([]);
				expect(pageErrors).toEqual([]);
				expect(consoleErrors).toEqual([]);

				await context.close();
			} finally {
				await browser.close();
			}
		},
	);
});
