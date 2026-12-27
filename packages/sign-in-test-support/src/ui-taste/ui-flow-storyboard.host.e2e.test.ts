import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	framePacingSampleCount,
	measureFramePacing,
	observeLayout,
	readShiftWindow,
	restoreScroll,
	scrollActiveOwner,
	waitAnimationFrames,
} from '#sign-in-test-support/ui-taste/ui-taste-browser-probes';
import {
	beats,
	evaluateUiTasteJourney,
	journeyNames,
	uiTasteReportSchema,
	type ViewportProfile,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';
import {
	recordJourney,
	runStoryboard,
	withUiTasteBrowser,
	withUiTasteTarget,
	withStoryboardPage,
} from '#sign-in-test-support/ui-taste/ui-taste-runner';

useControlledSignInClock();
const host = z
	.enum(['cloudflare', 'node'])
	.default('cloudflare')
	.parse(process.env['SIGN_IN_TEST_HOST']);
const timeoutMs = 30000;
const viewportProfiles = ['phone-portrait', 'desktop'] as const;

it('writes four private Chromium frames per journey, the full JSON and a linked contact sheet', async () => {
	const { report, evidenceDir } = await runStoryboard({
		host,
		engines: ['chromium'],
		viewportProfiles,
		journeys: journeyNames,
		evidenceDir: null,
		timeoutMs,
	});
	try {
		expect(report.host).toBe(host);
		expect(report.journeys.map((row) => [row.viewportProfile, row.journey])).toEqual(
			viewportProfiles.flatMap((profile) => journeyNames.map((journey) => [profile, journey])),
		);
		expect(
			report.journeys
				.filter((row) => row.verdict === 'FAIL')
				.map((row) => ({
					journey: row.journey,
					viewportProfile: row.viewportProfile,
					failures: row.failures,
					framePacing: row.framePacing,
				})),
		).toEqual([]);
		expect(report.verdict).toBe('PASS');
		const json = path.join(evidenceDir, 'ui-taste-report.json');
		const html = path.join(evidenceDir, 'storyboard-index.html');
		expect((await stat(evidenceDir)).mode & 0o777).toBe(0o700);
		expect((await stat(json)).mode & 0o777).toBe(0o600);
		expect((await stat(html)).mode & 0o777).toBe(0o600);
		expect(uiTasteReportSchema.parse(JSON.parse(await readFile(json, 'utf8')))).toEqual(report);
		const contactSheet = await readFile(html, 'utf8');
		await Promise.all(
			report.journeys.map(async (row) => {
				expect(row.screenshots.map((shot) => shot.beat)).toEqual(beats);
				expect(row.pageLoadCls).not.toBeNull();
				expect(row.webFontLoaded.interLoaded).toBe(true);
				if (row.viewport.width < 640) {
					expect(row.mobileChromeDensity?.firstContentTopPx).toBeGreaterThanOrEqual(0);
					if (row.journey === 'approvals' || row.journey === 'workspaces')
						expect(row.mobileChromeDensity?.orphanActionRows).toBe(0);
				} else expect(row.mobileChromeDensity).toBeNull();
				expect(row.framePacing.sampleCount).toBe(framePacingSampleCount);
				expect(row.framePacing.cpuThrottleRate).toBe(4);
				if (row.journey === 'people') expect(row.checkedEmails).toBeGreaterThanOrEqual(5);
				await Promise.all(
					row.screenshots.map(async (shot) => {
						const filename = path.join(evidenceDir, shot.file);
						expect(contactSheet).toContain(`src="${shot.file}"`);
						expect((await stat(filename)).mode & 0o777).toBe(0o600);
						const png = await readFile(filename);
						expect(png.byteLength).toBe(shot.byteLength);
						expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
					}),
				);
			}),
		);
	} catch (error) {
		process.stderr.write(`Storyboard evidence kept in ${evidenceDir}\n`);
		throw error;
	}
	await rm(evidenceDir, { recursive: true, force: true });
});

const faults = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'viewport'] as const;
type Fault = (typeof faults)[number];
async function injectFault(page: Page, fault: Fault): Promise<void> {
	await page.evaluate((probe: Fault) => {
		const main = document.querySelector('main[data-sb-main]');
		if (!(main instanceof HTMLElement)) throw new Error('Missing shell main');
		const block = document.createElement('div');
		switch (probe) {
			case 'viewport':
				document
					.querySelector('meta[name="viewport"]')
					?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1');
				break;
			case 'P1': {
				const input = document.querySelector('#membership-email');
				if (!(input instanceof HTMLInputElement)) throw new Error('Missing lookup field');
				input.style.setProperty('font-size', '11px', 'important');
				break;
			}
			case 'P2':
				block.style.setProperty('width', '620px', 'important');
				block.style.setProperty('height', '10px');
				main.appendChild(block);
				break;
			case 'P3':
				block.style.setProperty('position', 'fixed', 'important');
				block.style.setProperty('width', '10px');
				block.style.setProperty('height', '10px');
				main.appendChild(block);
				break;
			case 'P4': {
				const header = document.querySelector('header[data-sb-top-bar="phone"]');
				if (!(header instanceof HTMLElement)) throw new Error('Missing phone header');
				header.style.setProperty('position', 'static', 'important');
				break;
			}
			case 'P5':
				if (window.innerWidth < 640)
					document.documentElement.style.setProperty('overflow', 'hidden', 'important');
				else main.style.setProperty('overflow-y', 'hidden', 'important');
				break;
			case 'P6': {
				const frame = document.querySelector('[data-sb-frame="switchboard-shell"]');
				if (!(frame instanceof HTMLElement)) throw new Error('Missing shell frame');
				frame.style.setProperty('min-height', '0', 'important');
				frame.style.setProperty('max-height', '520px', 'important');
				frame.style.setProperty('overflow', 'hidden', 'important');
				break;
			}
			case 'P7': {
				const button = document.querySelector(
					'table[aria-label="Members"] button[aria-label^="Look up "]',
				);
				if (!(button instanceof HTMLElement)) throw new Error('Missing member email');
				button.style.setProperty('word-break', 'break-all', 'important');
				button.style.setProperty('max-width', '72px', 'important');
				break;
			}
			case 'P8':
				window.console.error('probe-fault');
				break;
			case 'P9':
				block.style.setProperty('height', '420px');
				block.style.setProperty('flex-shrink', '0');
				main.parentNode?.insertBefore(block, main);
				break;
		}
	}, fault);
	await waitAnimationFrames(page, 2);
}

async function checkScrollControl(page: Page, profile: ViewportProfile): Promise<void> {
	if (profile === 'desktop') {
		await page.locator('main[data-sb-main]').evaluate((main) => {
			const spacer = document.createElement('div');
			spacer.style.setProperty('height', '1800px');
			spacer.style.setProperty('flex-shrink', '0');
			main.appendChild(spacer);
		});
	}
	const control = await scrollActiveOwner(page, false);
	expect(control.scrollable).toBe(true);
	expect(control.afterScrollTop).toBeGreaterThan(control.beforeScrollTop);
	expect(control.scrollChainingTrapped).toBe(false);
	if (profile === 'phone-portrait') expect(control.stickyHeaderOcclusionPx).toBe(0);
	await restoreScroll(page);
}

it('P1–P9 and the viewport check reject isolated faults on the served pages without bypassing CSP', async () => {
	await withUiTasteTarget(host, async (target) =>
		withUiTasteBrowser(target, { engine: 'chromium', timeoutMs }, async (browser) => {
			const cases = [
				...faults.map((fault) => ({ fault, viewportProfile: 'phone-portrait' }) as const),
				{ fault: 'P5', viewportProfile: 'desktop' } as const,
			];
			await cases.reduce(async (previous, { fault, viewportProfile }) => {
				await previous;
				const journey = fault === 'P3' ? 'approvals' : 'people';
				const scenario = { ...browser, journey, viewportProfile } as const;
				if (fault === 'P9') {
					await withStoryboardPage(scenario, async ({ page }) => {
						const control = await readShiftWindow(page);
						expect(control.cls).not.toBeNull();
						expect(control.cls).toBeLessThanOrEqual(0.25);
						expect(control.cspViolations).toBe(0);
					});
				}
				await withStoryboardPage(scenario, async ({ page, errors }) => {
					const layout = await observeLayout(page);
					expect(layout.horizontalOverflowPx).toBeLessThanOrEqual(1);
					expect(layout.appViewportZoomLocked).toBe(true);
					expect(layout.undersizedPhoneInputs).toEqual([]);
					expect(layout.fixedInsideMainCount).toBe(0);
					expect(layout.midWordEmailBreaks).toEqual([]);
					if (viewportProfile === 'phone-portrait') expect(layout.deadVoidGapPx).toBe(0);
					expect(errors).toEqual({ consoleErrors: 0, pageErrors: 0 });
					if (fault === 'P4' || fault === 'P5') await checkScrollControl(page, viewportProfile);
					if (fault === 'P9')
						expect((await measureFramePacing(page, 4)).sampleCount).toBe(framePacingSampleCount);
					expect(await page.evaluate(() => window.switchboardShiftMeter.cspViolations)).toBe(0);
					await injectFault(page, fault);
					const result = await observeLayout(page);
					const shifts = await readShiftWindow(page);
					expect(shifts.cspViolations, fault).toBe(0);
					switch (fault) {
						case 'viewport':
							expect(result.appViewportZoomLocked).toBe(false);
							break;
						case 'P1':
							expect(result.undersizedPhoneInputs.length).toBeGreaterThan(0);
							break;
						case 'P2':
							expect(result.horizontalOverflowPx).toBeGreaterThan(1);
							break;
						case 'P3':
							expect(result.fixedInsideMainCount).toBeGreaterThan(0);
							break;
						case 'P4': {
							const scroll = await scrollActiveOwner(page, false);
							expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
							expect(scroll.stickyHeaderOcclusionPx).toBeGreaterThan(2);
							break;
						}
						case 'P5': {
							const scroll = await scrollActiveOwner(page, false);
							expect(scroll.scrollable).toBe(true);
							expect(scroll.beforeScrollTop).toBe(0);
							expect(scroll.scrollChainingTrapped).toBe(true);
							break;
						}
						case 'P6':
							expect(result.deadVoidGapPx).toBeGreaterThan(16);
							break;
						case 'P7':
							expect(result.midWordEmailBreaks.length).toBeGreaterThan(0);
							break;
						case 'P8':
							expect(errors.consoleErrors).toBe(1);
							break;
						case 'P9':
							expect(shifts.cls).not.toBeNull();
							expect(shifts.cls).toBeGreaterThan(0.25);
							break;
					}
				});
			}, Promise.resolve());
		}),
	);
});

it('P10 fails the journey when Inter cannot load even after font requests settle', async () => {
	const evidenceDir = await mkdtemp(path.join(tmpdir(), 'switchboard-font-'));
	try {
		await withUiTasteTarget(host, async (target) =>
			withUiTasteBrowser(target, { engine: 'chromium', timeoutMs }, async (browser) => {
				let blocked = 0;
				const observation = await recordJourney(
					{
						...browser,
						journey: 'sign-in-landing',
						viewportProfile: 'phone-portrait',
						beforeNavigate: async (page: Page): Promise<void> => {
							await page.route('**/assets/fonts/inter-*.woff2', async (route) => {
								blocked += 1;
								await route.abort();
							});
						},
					},
					evidenceDir,
				);
				expect(blocked).toBeGreaterThan(0);
				expect(observation.webFontLoaded.interLoaded).toBe(false);
				expect(evaluateUiTasteJourney(observation).failures).toContain('webFontLoaded');
			}),
		);
	} finally {
		await rm(evidenceDir, { recursive: true, force: true });
	}
});

it('P11 distinguishes bare, expanded and clipped buttons and counts only a lone action row', async () => {
	await withUiTasteTarget(host, async (target) =>
		withUiTasteBrowser(target, { engine: 'chromium', timeoutMs }, async (browser) =>
			withStoryboardPage(
				{ ...browser, journey: 'approvals', viewportProfile: 'phone-narrow' },
				async ({ page }) => {
					const baseline = await observeLayout(page);
					expect(baseline.mobileChromeDensity?.orphanActionRows).toBe(0);
					await page.evaluate(() => {
						const main = document.querySelector('main[data-sb-main]');
						if (!main) throw new Error('Missing approvals main');
						const controls = document.createElement('div');
						controls.style.display = 'flex';
						controls.style.gap = '24px';
						controls.style.padding = '16px';
						for (const label of ['Bare', 'Expanded', 'Clipped']) {
							const wrapper = document.createElement('div');
							const button = document.createElement('button');
							button.setAttribute('aria-label', label);
							button.style.display = 'block';
							button.style.width = label === 'Bare' ? '28px' : '32px';
							button.style.height = button.style.width;
							if (label !== 'Bare') button.classList.add('sb-phone-hitbox');
							if (label === 'Clipped') {
								wrapper.style.overflow = 'hidden';
								wrapper.style.height = '32px';
							}
							wrapper.appendChild(button);
							controls.appendChild(wrapper);
						}
						main.insertBefore(controls, main.firstChild);
						for (const label of ['Refresh', 'Load more', 'Clear']) {
							const row = document.createElement('div');
							row.style.display = 'flex';
							row.style.justifyContent = 'flex-end';
							row.style.height = '36px';
							row.style.width = '100%';
							if (label === 'Load more') row.setAttribute('data-sb-action-footer', '');
							if (label === 'Clear') row.appendChild(document.createTextNode('No matches'));
							const button = document.createElement('button');
							button.textContent = label;
							button.style.width = '84px';
							row.appendChild(button);
							const outer = document.createElement('div');
							outer.appendChild(row);
							if (label === 'Refresh') outer.setAttribute('data-probe-row', '');
							main.insertBefore(outer, controls.nextSibling);
						}
					});
					const { compactTouchTargets: targets, mobileChromeDensity } = await observeLayout(page);
					expect(targets.sample.find((sample) => sample.label === 'Bare')).toMatchObject({
						width: 28,
						height: 28,
					});
					expect(targets.flaggedLabels).not.toContain('Expanded');
					expect(
						targets.sample.find((sample) => sample.label === 'Clipped')?.hitTestMisses,
					).toBeGreaterThan(0);
					expect(mobileChromeDensity?.orphanActionRows).toBe(1);
					await page.locator('[data-probe-row]').evaluate((row) => row.remove());
					expect((await observeLayout(page)).mobileChromeDensity?.orphanActionRows).toBe(0);
					expect((await readShiftWindow(page)).cspViolations).toBe(0);
				},
			),
		),
	);
});

it('P12 rejects Turnstile overhang inside the 360px sign-in card even when the page fits', async (): Promise<void> => {
	const evidenceDir = await mkdtemp(path.join(tmpdir(), 'switchboard-turnstile-'));
	try {
		await withUiTasteTarget(host, async (target) =>
			withUiTasteBrowser(
				target,
				{ engine: 'chromium', timeoutMs },
				async (browser): Promise<void> => {
					const scenario = {
						...browser,
						journey: 'sign-in-landing',
						viewportProfile: 'phone-narrow',
					} as const;
					const baseline = await recordJourney(scenario, evidenceDir);
					expect(baseline.turnstileOverhangPx).toBe(0);
					expect(evaluateUiTasteJourney(baseline)).toMatchObject({
						verdict: 'PASS',
						clsNeedsImprovement: false,
					});

					await withStoryboardPage(scenario, async ({ page }): Promise<void> => {
						const widget = page.locator('[data-ui-taste-turnstile-stub]');
						expect(await widget.getAttribute('data-size')).toBe('flexible');
						expect((await observeLayout(page)).turnstileOverhangPx).toBe(0);
						const padding = await page.locator('[data-slot="card"]').evaluate((card): string => {
							// Undo the sign-in card's narrow padding too, or it hides the wider card.
							card.closest('[data-sb-narrow-compact]')?.removeAttribute('data-sb-narrow-compact');
							card.classList.replace('px-4', 'px-6');
							return getComputedStyle(card).paddingLeft;
						});
						expect(padding).toBe('21px');
						await waitAnimationFrames(page, 2);
						const defective = await observeLayout(page);
						expect(defective.horizontalOverflowPx).toBeLessThanOrEqual(1);
						expect(defective.turnstileOverhangPx).toBeGreaterThanOrEqual(10);
						expect((await readShiftWindow(page)).cspViolations).toBe(0);
						// Hold all other readings fixed to isolate the new guard.
						expect(
							evaluateUiTasteJourney({
								...baseline,
								turnstileOverhangPx: defective.turnstileOverhangPx,
							}),
						).toMatchObject({ verdict: 'FAIL', failures: ['turnstileOverhangPx'] });
					});
				},
			),
		);
	} finally {
		await rm(evidenceDir, { recursive: true, force: true });
	}
});
