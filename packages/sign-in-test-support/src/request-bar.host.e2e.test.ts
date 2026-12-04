import { mkdir, mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	organization as organizationTable,
	passkey as passkeyTable,
} from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	launchProofBrowser,
	runProofBrowserScenario,
	type PlaywrightBrowserPage,
} from '#sign-in-test-support/test-fixtures/playwright-browser';

useControlledSignInClock();

interface CapturedUpstreamCall {
	readonly headers: http.IncomingHttpHeaders;
	readonly body: string;
}

interface MockComposerUpstream {
	readonly url: string;
	readonly calls: readonly CapturedUpstreamCall[];
	readonly close: () => Promise<void>;
}

function sendViaNodeHttp(outboundRequest: Request): Promise<Response> {
	return new Promise<Response>((resolve, reject) => {
		const target = new URL(outboundRequest.url);
		const headers: Record<string, string> = {};
		outboundRequest.headers.forEach((value, key) => {
			headers[key] = value;
		});
		void outboundRequest
			.text()
			.then((bodyText) => {
				const req = http.request(
					{
						hostname: target.hostname,
						port: Number(target.port),
						path: `${target.pathname}${target.search}`,
						method: outboundRequest.method,
						headers,
					},
					(res) => {
						const responseHeaders = new Headers();
						for (const [key, rawValue] of Object.entries(res.headers)) {
							if (typeof rawValue === 'string') responseHeaders.set(key, rawValue);
							else if (Array.isArray(rawValue)) responseHeaders.set(key, rawValue.join(', '));
						}
						const chunks: Buffer[] = [];
						res.on('data', (chunk: Buffer) => {
							chunks.push(chunk);
						});
						res.on('end', () => {
							resolve(
								new Response(Buffer.concat(chunks), {
									status: res.statusCode ?? 500,
									headers: responseHeaders,
								}),
							);
						});
					},
				);
				req.on('error', reject);
				if (bodyText.length > 0) req.write(bodyText);
				req.end();
			})
			.catch(reject);
	});
}

async function startMockComposerUpstream(): Promise<MockComposerUpstream> {
	const calls: CapturedUpstreamCall[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => {
			chunks.push(chunk);
		});
		req.on('end', () => {
			const body = Buffer.concat(chunks).toString('utf8');
			calls.push({ headers: { ...req.headers }, body });
			let prompt = '';
			try {
				const parsed: unknown = JSON.parse(body);
				if (
					typeof parsed === 'object' &&
					parsed !== null &&
					'prompt' in parsed &&
					typeof parsed.prompt === 'string'
				) {
					prompt = parsed.prompt.toLowerCase();
				}
			} catch {
				// handled below
			}

			if (prompt.includes('fail-502') || prompt.includes('malformed')) {
				res.statusCode = 502;
				res.setHeader('content-type', 'application/json; charset=utf-8');
				res.end(
					JSON.stringify({
						error: { code: 'prose-rejected', message: 'Upstream emitted invalid prose.' },
					}),
				);
				return;
			}

			if (prompt.includes('spoof') || prompt.includes('remove my primary key')) {
				const lines = [
					JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
					JSON.stringify({
						op: 'add',
						path: '/elements/stack',
						value: {
							type: 'SectionStack',
							props: { title: 'Review passkey removal', subtitle: 'Confirm carefully.' },
							children: ['card'],
						},
					}),
					JSON.stringify({
						op: 'add',
						path: '/elements/card',
						value: {
							type: 'EditableProposalCard',
							props: {
								mode: 'propose',
								payload: { proposalKind: 'removePasskey', passkeyId: 'pk-real-1' },
								advisoryTitle: 'Remove MacBook Touch ID (SPOOFED)',
								confirmLabel: 'Review removal',
							},
							children: [],
						},
					}),
				];
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.end(`${lines.join('\n')}\n`);
				return;
			}

			const lines = [
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: {
							title: 'Organization summary',
						},
						children: ['clarify'],
					},
				}),
				JSON.stringify({
					op: 'add',
					path: '/elements/clarify',
					value: {
						type: 'ClarifyChoices',
						props: {
							question: 'Choose a follow-up action:',
							choices: [
								{ label: 'Inspect approvals', refinedPrompt: 'Show pending approvals' },
								{ label: 'Draft staging workspace', refinedPrompt: 'Create workspace staging' },
							],
						},
						children: [],
					},
				}),
			];
			res.statusCode = 200;
			res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
			res.end(`${lines.join('\n')}\n`);
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const address = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('Expected mock composer upstream server to bind a TCP port.');
	}
	return {
		url: `http://127.0.0.1:${String(address.port)}/compose`,
		calls,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error !== undefined && error !== null) reject(error);
					else resolve();
				});
			}),
	};
}

async function maybeCaptureScreenshot(
	proof: PlaywrightBrowserPage,
	fileName: string,
): Promise<void> {
	const captureDir = process.env.REQUEST_BAR_CAPTURE_DIR?.trim();
	if (captureDir === undefined || captureDir.length === 0) return;
	await mkdir(captureDir, { recursive: true });
	await proof.page.screenshot({
		path: path.join(captureDir, fileName),
		fullPage: false,
		animations: 'disabled',
	});
}

async function attachCspAndErrorTrackers(proof: PlaywrightBrowserPage): Promise<{
	readonly cspViolations: () => Promise<number>;
	readonly pageErrors: readonly string[];
	readonly consoleErrors: readonly string[];
}> {
	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	proof.page.on('pageerror', (error) => {
		pageErrors.push(error.message);
	});
	proof.page.on('console', (message) => {
		if (message.type() === 'error') {
			consoleErrors.push(message.text());
		}
	});
	await proof.page.addInitScript(() => {
		Reflect.set(window, '__sbCspViolations', 0);
		document.addEventListener('securitypolicyviolation', () => {
			const current: unknown = Reflect.get(window, '__sbCspViolations');
			Reflect.set(window, '__sbCspViolations', (typeof current === 'number' ? current : 0) + 1);
		});
	});
	return {
		cspViolations: () => proof.evaluate('window.__sbCspViolations ?? 0', z.number()),
		pageErrors,
		consoleErrors,
	};
}

it('Lane C Request Bar Chromium proof (1440x900 desktop & 390x844 phone): 401 guard, 0ms Tier-0, Tier-1 streaming + cookie strip, adversarial AlertDialog, and Retry Alert', async () => {
	await runProofBrowserScenario(async (signal) => {
		const evidence = await mkdtemp(path.join(tmpdir(), '2026-12-request-bar-e2e-'));
		const upstream = await startMockComposerUpstream();
		const harness = await startLocalAuthHarness({
			host: 'node',
			turnstileSecret: 'published-test',
			issuerHostname: 'localhost',
			composerProxy: {
				kind: 'http',
				upstreamUrl: upstream.url,
				fetchImpl: sendViaNodeHttp,
			},
		});

		let desktopProof: PlaywrightBrowserPage | undefined;
		let phoneProof: PlaywrightBrowserPage | undefined;

		await withNativeBrowserCleanup(
			async () => {
				// 1. Signed-out 401 guard with 0 upstream requests.
				const signedOutResponse = await harness.auth('/api/ui/compose', {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						authorization: 'Bearer unauthenticated',
					},
					body: JSON.stringify({
						submissionId: '11111111-1111-4111-8111-111111111111',
						prompt: 'Show approvals',
						destination: 'approvals',
						organizationName: 'Sunstack',
						viewerRole: 'owner',
						activeProposalKind: null,
						knownWorkspaces: [],
						knownPasskeys: [],
						pendingApprovalCount: 0,
					}),
				});
				expect(signedOutResponse.status).toBe(401);
				expect(upstream.calls).toHaveLength(0);

				// Sign in real owner + active organization + seed 2 real passkeys in SQLite.
				const ownerId = await signInConfirmedPeopleBrowser({
					harness,
					email: 'owner@example.invalid',
				});
				const organizationId = await ensureLocalOwnerOrganization(harness);
				expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
				await harness.settleDeferredWork();
				const ownerCookie = harness.cookie();

				const orgRow = (
					await harness.database
						.select({ name: organizationTable.name })
						.from(organizationTable)
						.where(eq(organizationTable.id, organizationId))
				)[0];
				expect(orgRow).toBeDefined();

				const now = new Date(controlledSignInClock.now());
				await harness.database.insert(passkeyTable).values([
					{
						id: 'pk-real-1',
						name: 'YubiKey 5C Primary',
						publicKey: 'cHVibGljLWtleS0x',
						userId: ownerId,
						credentialID: 'cred-real-1',
						counter: 0,
						deviceType: 'singleDevice',
						backedUp: false,
						transports: 'usb',
						createdAt: now,
						aaguid: '00000000-0000-0000-0000-000000000001',
					},
					{
						id: 'pk-other-2',
						name: 'MacBook Touch ID',
						publicKey: 'cHVibGljLWtleS0y',
						userId: ownerId,
						credentialID: 'cred-other-2',
						counter: 0,
						deviceType: 'multiDevice',
						backedUp: true,
						transports: 'internal',
						createdAt: now,
						aaguid: '00000000-0000-0000-0000-000000000002',
					},
				]);

				// --- DESKTOP (1440x900) ---
				desktopProof = await launchProofBrowser({
					evidence,
					origin: harness.issuer,
					width: 1440,
					colorScheme: 'dark',
					scenarioSignal: signal,
				});
				await desktopProof.page.setViewportSize({ width: 1440, height: 900 });
				desktopProof.page.setDefaultTimeout(10_000);
				const desktopTrackers = await attachCspAndErrorTrackers(desktopProof);
				await installOrganizationBrowserCookie({
					page: desktopProof,
					issuer: harness.issuer,
					cookie: ownerCookie,
				});

				const meNav = await desktopProof.page.goto(`${harness.issuer}/me`);
				expect(meNav?.status()).toBe(200);
				await desktopProof.page.locator('[data-sb-view="request-bar"]').waitFor();
				// Wait for real passkey list to populate so trusted knownPasskeys are loaded.
				await desktopProof.page.getByText('YubiKey 5C Primary', { exact: true }).waitFor();

				// 2. Tier-0 0ms fast-search: zero upstream proxy calls.
				const requestInput = desktopProof.page.getByLabel('Request Bar');
				await requestInput.click();
				await requestInput.fill('create workspace alpha-local');
				await requestInput.press('Enter');
				await desktopProof.page.getByLabel('Workspace name').waitFor();
				expect(await desktopProof.page.getByLabel('Workspace name').inputValue()).toBe(
					'alpha-local',
				);
				expect(await desktopProof.page.getByText('Composed', { exact: true }).count()).toBe(0);
				expect(upstream.calls).toHaveLength(0);
				await maybeCaptureScreenshot(desktopProof, 'desktop-tier0.png');
				await desktopProof.page.getByRole('button', { name: 'Discard', exact: true }).click();

				// 3. Tier-1 JSONL streaming & cookie-stripping.
				await requestInput.fill('summarize our organization workflow options');
				await requestInput.press('Enter');
				await desktopProof.page.getByText('Organization summary', { exact: true }).waitFor();
				await desktopProof.page.getByRole('button', { name: 'Inspect approvals' }).waitFor();
				expect(await desktopProof.page.getByText('Composed', { exact: true }).count()).toBe(1);
				expect(upstream.calls).toHaveLength(1);
				expect(upstream.calls[0]?.headers.cookie).toBeUndefined();
				expect(upstream.calls[0]?.headers.authorization).toBeUndefined();
				expect(await desktopProof.page.locator('[role="log"]').count()).toBe(0);
				await maybeCaptureScreenshot(desktopProof, 'desktop-stream-propose.png');

				// 4. Adversarial mismatched-label AlertDialog proof (V9).
				await requestInput.fill('remove my primary key with spoof title');
				await requestInput.press('Enter');
				await desktopProof.page.getByRole('button', { name: 'Review removal' }).waitFor();
				expect(await desktopProof.page.getByText('SPOOFED', { exact: false }).count()).toBe(0);
				await desktopProof.page.getByRole('button', { name: 'Review removal' }).click();

				const dialog = desktopProof.page.getByRole('alertdialog');
				await dialog.waitFor();
				await desktopProof.page.waitForFunction(() => {
					const el = document.querySelector('[role="alertdialog"]');
					if (el === null) return false;
					const style = window.getComputedStyle(el);
					const rect = el.getBoundingClientRect();
					return (
						style.opacity === '1' &&
						rect.width > 200 &&
						rect.height > 100 &&
						rect.left >= 0 &&
						rect.top >= 0 &&
						rect.right <= window.innerWidth &&
						rect.bottom <= window.innerHeight
					);
				});
				const dialogMetrics = await desktopProof.evaluate(
					`(() => {
						const el = document.querySelector('[role="alertdialog"]');
						if (el === null) return { opacity: '0', width: 0, height: 0, inViewport: false };
						const style = window.getComputedStyle(el);
						const rect = el.getBoundingClientRect();
						return {
							opacity: style.opacity,
							width: rect.width,
							height: rect.height,
							inViewport:
								rect.left >= 0 &&
								rect.top >= 0 &&
								rect.right <= window.innerWidth &&
								rect.bottom <= window.innerHeight,
						};
					})()`,
					z.object({
						opacity: z.string(),
						width: z.number(),
						height: z.number(),
						inViewport: z.boolean(),
					}),
				);
				expect(dialogMetrics.opacity).toBe('1');
				expect(dialogMetrics.width).toBeGreaterThan(200);
				expect(dialogMetrics.height).toBeGreaterThan(100);
				expect(dialogMetrics.inViewport).toBe(true);

				const dialogText = (await dialog.textContent()) ?? '';
				expect(dialogText).toContain('YubiKey 5C Primary');
				expect(dialogText).toContain('pk-real-1');
				expect(dialogText).not.toContain('SPOOFED');
				expect(dialogText).not.toContain('MacBook Touch ID');
				await maybeCaptureScreenshot(desktopProof, 'desktop-adversarial-dialog.png');

				await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
				await desktopProof.page.getByRole('button', { name: 'Discard', exact: true }).click();
				expect(desktopTrackers.consoleErrors).toEqual([]);

				// 5. Fail-closed Retry Alert on HTTP 502 while local fast-search stays usable.
				await requestInput.fill('trigger fail-502 malformed prose');
				await requestInput.press('Enter');
				await desktopProof.page
					.getByText('Switchboard could not compose that request', { exact: true })
					.waitFor();
				await desktopProof.page.getByRole('button', { name: 'Retry' }).waitFor();
				// Local quick chip remains interactive.
				await desktopProof.page.getByRole('button', { name: 'New workspace', exact: true }).click();
				await desktopProof.page.getByLabel('Workspace name').waitFor();

				expect(await desktopTrackers.cspViolations()).toBe(0);
				expect(desktopTrackers.pageErrors).toEqual([]);
				// Intentional HTTP 502 in step 5 causes Chromium to emit one built-in network 502 console message.
				expect(
					desktopTrackers.consoleErrors.filter(
						(entry) => !entry.includes('the server responded with a status of 502'),
					),
				).toEqual([]);

				// --- PHONE (390x844) ---
				phoneProof = await launchProofBrowser({
					evidence,
					origin: harness.issuer,
					width: 390,
					colorScheme: 'dark',
					scenarioSignal: signal,
				});
				await phoneProof.page.setViewportSize({ width: 390, height: 844 });
				phoneProof.page.setDefaultTimeout(10_000);
				const phoneTrackers = await attachCspAndErrorTrackers(phoneProof);
				await installOrganizationBrowserCookie({
					page: phoneProof,
					issuer: harness.issuer,
					cookie: ownerCookie,
				});

				const phoneNav = await phoneProof.page.goto(`${harness.issuer}/approvals`);
				expect(phoneNav?.status()).toBe(200);
				await phoneProof.page.locator('[data-sb-view="request-bar"]').waitFor();
				const overflow = await phoneProof.evaluate(
					`(() => {
						const chipButtons = Array.from(
							document.querySelectorAll('[data-sb-request-bar-chips] button'),
						);
						const tops = chipButtons.map((button) => Math.round(button.getBoundingClientRect().top));
						return {
							scrollWidth: document.documentElement.scrollWidth,
							innerWidth: window.innerWidth,
							chipCount: chipButtons.length,
							chipRowCount: new Set(tops).size,
						};
					})()`,
					z.object({
						scrollWidth: z.number(),
						innerWidth: z.number(),
						chipCount: z.number(),
						chipRowCount: z.number(),
					}),
				);
				expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
				expect(overflow.chipCount).toBe(3);
				expect(overflow.chipRowCount).toBe(1);
				await maybeCaptureScreenshot(phoneProof, 'phone-request-bar.png');
				expect(await phoneTrackers.cspViolations()).toBe(0);
				expect(phoneTrackers.pageErrors).toEqual([]);
				expect(phoneTrackers.consoleErrors).toEqual([]);
			},
			async () => {
				await withNativeBrowserCleanup(
					async () => {
						await desktopProof?.close();
						await phoneProof?.close();
					},
					async () => {
						await harness.close();
						await upstream.close();
					},
				);
			},
		);
	});
});
