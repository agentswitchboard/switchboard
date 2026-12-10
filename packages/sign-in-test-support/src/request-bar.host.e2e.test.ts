import { mkdir, mkdtemp } from 'node:fs/promises';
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
import {
	MOCK_PRIMARY_PASSKEY_ID,
	MOCK_SECONDARY_PASSKEY_ID,
	sendViaNodeHttp,
	startMockComposerUpstream,
} from '#sign-in-test-support/test-fixtures/mock-composer-upstream';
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
import {
	proveDesktopRequestBarUx,
	provePhoneSecurityUx,
} from '#sign-in-test-support/test-fixtures/request-bar-ux-geometry-proofs';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();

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
		const standInCentral = await startStandInCentralApprovals({
			views: [],
			endedAt: '2030-01-01T00:00:00Z',
		});
		const harness = await startLocalAuthHarness({
			host: 'node',
			turnstileSecret: 'published-test',
			issuerHostname: 'localhost',
			centralWebSocketOrigin: standInCentral.webSocketOrigin,
			composerProxy: {
				kind: 'http',
				upstreamUrl: upstream.url,
				fetchImpl: sendViaNodeHttp,
			},
		});

		let desktopProof: PlaywrightBrowserPage | undefined;
		let phoneProof: PlaywrightBrowserPage | undefined;
		let desktop1280Proof: PlaywrightBrowserPage | undefined;
		let phone390Proof: PlaywrightBrowserPage | undefined;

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
						id: MOCK_PRIMARY_PASSKEY_ID,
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
						id: MOCK_SECONDARY_PASSKEY_ID,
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
				// Clarify choices render as structured entity rows: target title + action button.
				const approvalsChoiceRow = desktopProof.page.locator('[data-sb-clarify-target="approval"]');
				await approvalsChoiceRow.waitFor();
				expect(await approvalsChoiceRow.textContent()).toContain('Pending approvals');
				await approvalsChoiceRow
					.getByRole('button', { name: 'Inspect Pending approvals', exact: true })
					.waitFor();
				expect(await desktopProof.page.locator('.lucide-arrow-up-right').count()).toBe(0);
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
				expect(dialogText).toContain(MOCK_PRIMARY_PASSKEY_ID);
				expect(dialogText).not.toContain('SPOOFED');
				expect(dialogText).not.toContain('MacBook Touch ID');
				await maybeCaptureScreenshot(desktopProof, 'desktop-adversarial-dialog.png');

				await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
				await desktopProof.page.getByRole('button', { name: 'Discard', exact: true }).click();
				expect(desktopTrackers.consoleErrors).toEqual([]);

				// 4b. Real progressive Tier-1 detail-drawer streaming BEFORE EOF (P1-1 + P1-7 + P2-1):
				//     frame 1 opens header-only loading state; section + escalate stay read-only until `done`;
				//     post-`done` escalation hands off into EditableProposal -> TrustedDestructiveConfirmDialog.
				await requestInput.fill('open passkey gated drawer');
				await requestInput.press('Enter');
				const desktopDrawer = desktopProof.page.locator('[data-sb-view="detail-drawer"]');
				await desktopDrawer.waitFor();
				expect(await desktopDrawer.getAttribute('data-direction')).toBe('right');
				await desktopDrawer.getByText('Passkey gated audit', { exact: true }).waitFor();
				await desktopDrawer.getByText('Loading details…', { exact: true }).waitFor();
				expect(await desktopDrawer.getByRole('button', { name: 'Remove passkey' }).count()).toBe(0);

				// Release section + escalate while holding back `done` -> section paints, escalation stays withheld.
				upstream.releaseNextGate();
				await desktopDrawer.getByText(MOCK_PRIMARY_PASSKEY_ID, { exact: true }).waitFor();
				await desktopDrawer.getByText('Completing inspection…', { exact: true }).waitFor();
				expect(await desktopDrawer.getByRole('button', { name: 'Remove passkey' }).count()).toBe(0);

				// Release `done` -> escalation button unlocks and hands off to TrustedDestructiveConfirmDialog.
				upstream.releaseNextGate();
				const escalateBtn = desktopDrawer.getByRole('button', { name: 'Remove passkey' });
				await escalateBtn.waitFor();
				await escalateBtn.click();
				await desktopDrawer.waitFor({ state: 'detached' });
				await desktopProof.page.getByRole('button', { name: 'Remove passkey' }).click();
				const escalatedDialog = desktopProof.page.getByRole('alertdialog');
				await escalatedDialog.waitFor();
				expect((await escalatedDialog.textContent()) ?? '').toContain('YubiKey 5C Primary');
				expect((await escalatedDialog.textContent()) ?? '').toContain(MOCK_PRIMARY_PASSKEY_ID);
				await escalatedDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
				await desktopProof.page.getByRole('button', { name: 'Discard', exact: true }).click();

				// 4c. Escalation from streamed detail-drawer is blocked when an active proposal draft exists (P1-7):
				//     existing draft stays preserved and notice explains why.
				await requestInput.fill('create workspace keep-this-draft');
				await requestInput.press('Enter');
				await desktopProof.page.getByLabel('Workspace name').waitFor();
				expect(await desktopProof.page.getByLabel('Workspace name').inputValue()).toBe(
					'keep-this-draft',
				);

				await requestInput.fill('open passkey audit drawer');
				await requestInput.press('Enter');
				await desktopDrawer.waitFor();
				await desktopDrawer.getByText('Verified sign-in', { exact: true }).waitFor();
				await desktopDrawer.getByRole('button', { name: 'Remove passkey' }).click();
				await desktopDrawer.waitFor({ state: 'detached' });
				await desktopProof.page
					.getByText('Finish or discard the active draft before opening another proposal.', {
						exact: true,
					})
					.waitFor();
				// Active createWorkspace draft MUST remain preserved!
				expect(await desktopProof.page.getByLabel('Workspace name').inputValue()).toBe(
					'keep-this-draft',
				);
				await desktopProof.page.getByRole('button', { name: 'Discard', exact: true }).click();

				// 4d. Mid-stream drawer close retires stream so late frames never reopen + keyboard focus restores (P1-2 + P1-7).
				await requestInput.click();
				await requestInput.fill('open gated close drawer');
				await requestInput.press('Enter');
				await desktopDrawer.waitFor();
				await desktopDrawer.getByText('Dismissible live drawer', { exact: true }).waitFor();
				// Arm before Escape so the abort of the live mid-stream compose fetch cannot be missed.
				const abortedComposeRequest = desktopProof.page.waitForEvent('requestfailed', (request) =>
					request.url().includes('/api/ui/compose'),
				);
				await desktopProof.page.keyboard.press('Escape');
				await desktopDrawer.waitFor({ state: 'detached' });
				// Focus restored cleanly to the triggering Request Bar input.
				await desktopProof.page.waitForFunction(() => {
					const active = document.activeElement;
					return active !== null && active.getAttribute('aria-label') === 'Request Bar';
				});
				// Causal boundary in Chromium's network stack (R3 P2-1): Escape aborted the live compose
				// fetch while the late-frame gate is still held, so no late frame can have arrived yet.
				const failedComposeRequest = await abortedComposeRequest;
				expect(failedComposeRequest.failure()?.errorText).toContain('ERR_ABORTED');
				// Only now release the late frames; await upstream settlement so the Node listener drains
				// without hanging teardown (the host does not yet cancel its upstream body on client close).
				upstream.releaseNextGate();
				const closeOutcome = await upstream.waitForGatedCloseSettlement(signal);
				expect(['client-closed', 'late-written']).toContain(closeOutcome);
				await desktopProof.page.evaluate(
					() =>
						new Promise<void>((resolve) => {
							requestAnimationFrame(() => {
								requestAnimationFrame(() => resolve());
							});
						}),
				);
				expect(await desktopProof.page.locator('[data-sb-view="detail-drawer"]').count()).toBe(0);
				expect(await desktopProof.page.getByText('Late arrival').count()).toBe(0);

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
				// Phone viewport opens DetailDrawerHost from the bottom edge (D2 responsive direction).
				const phoneInput = phoneProof.page.getByLabel('Request Bar');
				await phoneInput.click();
				await phoneInput.fill('open passkey audit drawer');
				await phoneInput.press('Enter');
				const phoneDrawer = phoneProof.page.locator('[data-sb-view="detail-drawer"]');
				await phoneDrawer.waitFor();
				expect(await phoneDrawer.getAttribute('data-direction')).toBe('bottom');
				await phoneDrawer.getByRole('button', { name: 'Close', exact: true }).first().click();
				expect(await phoneTrackers.cspViolations()).toBe(0);
				expect(phoneTrackers.pageErrors).toEqual([]);
				expect(phoneTrackers.consoleErrors).toEqual([]);

				// --- REQUEST BAR UX GEOMETRY: DESKTOP (1280x840) on Security ---
				desktop1280Proof = await launchProofBrowser({
					evidence,
					origin: harness.issuer,
					width: 1280,
					colorScheme: 'dark',
					scenarioSignal: signal,
				});
				await desktop1280Proof.page.setViewportSize({ width: 1280, height: 840 });
				desktop1280Proof.page.setDefaultTimeout(10_000);
				const desktop1280Trackers = await attachCspAndErrorTrackers(desktop1280Proof);
				await installOrganizationBrowserCookie({
					page: desktop1280Proof,
					issuer: harness.issuer,
					cookie: ownerCookie,
				});
				await proveDesktopRequestBarUx({
					proof: desktop1280Proof,
					issuer: harness.issuer,
					upstream,
					capture: maybeCaptureScreenshot,
				});
				expect(await desktop1280Trackers.cspViolations()).toBe(0);
				expect(desktop1280Trackers.pageErrors).toEqual([]);
				expect(desktop1280Trackers.consoleErrors).toEqual([]);

				// --- REQUEST BAR UX GEOMETRY: PHONE (390x844) on Security ---
				phone390Proof = await launchProofBrowser({
					evidence,
					origin: harness.issuer,
					width: 390,
					colorScheme: 'dark',
					scenarioSignal: signal,
				});
				await phone390Proof.page.setViewportSize({ width: 390, height: 844 });
				phone390Proof.page.setDefaultTimeout(10_000);
				const phone390Trackers = await attachCspAndErrorTrackers(phone390Proof);
				await installOrganizationBrowserCookie({
					page: phone390Proof,
					issuer: harness.issuer,
					cookie: ownerCookie,
				});
				await provePhoneSecurityUx({
					proof: phone390Proof,
					issuer: harness.issuer,
					capture: maybeCaptureScreenshot,
				});
				expect(await phone390Trackers.cspViolations()).toBe(0);
				expect(phone390Trackers.pageErrors).toEqual([]);
				expect(phone390Trackers.consoleErrors).toEqual([]);
			},
			async () => {
				await withNativeBrowserCleanup(
					async () => {
						await desktopProof?.close();
						await phoneProof?.close();
						await desktop1280Proof?.close();
						await phone390Proof?.close();
					},
					async () => {
						await harness.close();
						await standInCentral.close();
						await upstream.close();
					},
				);
			},
		);
	});
});
