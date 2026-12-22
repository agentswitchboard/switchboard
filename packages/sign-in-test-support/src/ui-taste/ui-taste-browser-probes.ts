import type { Page } from 'playwright';

import { readLayoutHealth } from '#sign-in-test-support/bombadil/bombadil-spec-predicates';
import {
	layoutSchema,
	type Engine,
	type LayoutObservation,
	type FramePacing,
	type ScrollObservation,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';

interface ShiftMeter {
	total: number | null;
	cspViolations: number;
	setExpectWebKitScreenshotStyleToggle(armed: boolean): void;
	observer?: PerformanceObserver;
}
declare global {
	interface Window {
		switchboardShiftMeter: ShiftMeter;
	}
}

// Playwright 1.61.1 briefly inserts a "body {}" stylesheet to sync WebKit animations.
export function isWebKitScreenshotConsoleError(type: string, text: string): boolean {
	return (
		type === 'error' &&
		text ===
			"Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy."
	);
}

/** Playwright serializes this function into each document, so it must be self-contained. */
export function initializePageObservers(engine: Engine): void {
	let expectingStyleToggle = false;
	const meter: ShiftMeter = {
		total: null,
		cspViolations: 0,
		setExpectWebKitScreenshotStyleToggle(armed: boolean): void {
			expectingStyleToggle = engine === 'webkit' && armed;
		},
	};
	window.switchboardShiftMeter = meter;
	document.addEventListener('securitypolicyviolation', (event) => {
		if (
			expectingStyleToggle &&
			event.violatedDirective === 'style-src-elem' &&
			event.blockedURI === 'inline' &&
			event.sourceFile === ''
		) {
			expectingStyleToggle = false;
			return;
		}
		meter.cspViolations += 1;
	});
	if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('layout-shift')) return;
	meter.total = 0;
	meter.observer = new PerformanceObserver((entries) => {
		for (const entry of entries.getEntries()) {
			if ('hadRecentInput' in entry && entry.hadRecentInput === true) continue;
			if ('value' in entry && typeof entry.value === 'number' && meter.total !== null)
				meter.total += entry.value;
		}
	});
	meter.observer.observe({ type: 'layout-shift', buffered: true });
}

export async function installPageObservers(page: Page, engine: Engine): Promise<void> {
	await page.addInitScript(initializePageObservers, engine);
}

/** Drain queued shifts and start a new window at the beat boundary. */
export async function readShiftWindow(
	page: Page,
): Promise<{ cls: number | null; cspViolations: number }> {
	return page.evaluate(() => {
		const meter = window.switchboardShiftMeter;
		for (const entry of meter.observer?.takeRecords() ?? []) {
			if ('hadRecentInput' in entry && entry.hadRecentInput === true) continue;
			if ('value' in entry && typeof entry.value === 'number' && meter.total !== null)
				meter.total += entry.value;
		}
		const cls = meter.total;
		if (cls !== null) meter.total = 0;
		return { cls, cspViolations: meter.cspViolations };
	});
}

export async function waitAnimationFrames(page: Page, frames: number): Promise<void> {
	await page.evaluate(
		(count: number) =>
			Array.from({ length: count }).reduce<Promise<void>>(async (previous) => {
				await previous;
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			}, Promise.resolve()),
		frames,
	);
}

// With 40 intervals, nearest-rank p95 is the third slowest frame.
export const framePacingSampleCount = 40;

export async function measureFramePacing(
	page: Page,
	cpuThrottleRate: 4 | null,
): Promise<FramePacing> {
	const samples = await page.evaluate(async (timestampCount: number): Promise<number[]> => {
		const timestamps: number[] = [];
		await Array.from({ length: timestampCount }).reduce<Promise<void>>(
			async (previous: Promise<void>): Promise<void> => {
				await previous;
				const timestamp = await new Promise<number>((resolve: FrameRequestCallback): void => {
					requestAnimationFrame(resolve);
				});
				timestamps.push(timestamp);
			},
			Promise.resolve(),
		);
		return timestamps
			.slice(1)
			.map(
				(timestamp: number, index: number): number => timestamp - (timestamps[index] ?? timestamp),
			);
	}, framePacingSampleCount + 1);
	return summarizeFramePacing(samples, cpuThrottleRate);
}

export function summarizeFramePacing(
	samples: readonly number[],
	cpuThrottleRate: 4 | null,
): FramePacing {
	const sorted = samples.toSorted((left: number, right: number): number => left - right);
	const elapsed = samples.reduce((sum: number, value: number): number => sum + value, 0);
	return {
		sampleCount: samples.length,
		p50FrameMs: sorted[Math.ceil(samples.length * 0.5) - 1] ?? 0,
		p95FrameMs: sorted[Math.ceil(samples.length * 0.95) - 1] ?? 0,
		worstFrameMs: sorted.at(-1) ?? 0,
		droppedFramesOver32Ms: samples.filter((delta: number): boolean => delta > 32).length,
		effectiveFps: elapsed > 0 ? (1000 * samples.length) / elapsed : 0,
		cpuThrottleRate,
	};
}

export async function observeLayout(page: Page): Promise<LayoutObservation> {
	const layout = await page.evaluate(readLayoutHealth, undefined);
	const details = await page.evaluate(() => {
		const phone = window.innerWidth < 640;
		const signInContent = document.querySelector('[data-sb-view="sign-in-card"]');
		const widget = signInContent?.querySelector('[data-ui-taste-turnstile-stub]');
		let turnstileOverhangPx: number | null = null;
		if (
			signInContent &&
			widget?.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
		) {
			const card = signInContent.closest('[data-slot="card"]');
			if (!card) throw new Error('Missing sign-in card around Turnstile');
			const widgetRect = widget.getBoundingClientRect();
			const contentRect = signInContent.getBoundingClientRect();
			const cardRect = card.getBoundingClientRect();
			const cardStyle = getComputedStyle(card);
			const cardInnerLeft = cardRect.left + Number.parseFloat(cardStyle.borderLeftWidth);
			const cardInnerRight = cardRect.right - Number.parseFloat(cardStyle.borderRightWidth);
			turnstileOverhangPx = Math.round(
				Math.max(
					0,
					contentRect.left - widgetRect.left,
					widgetRect.right - contentRect.right,
					cardInnerLeft - widgetRect.left,
					widgetRect.right - cardInnerRight,
				),
			);
		}
		const frame = document.querySelector('[data-sb-frame="switchboard-shell"]');
		const main = document.querySelector('main[data-sb-main]');
		const tab = document.querySelector(
			'[data-sb-phone-tab-bar]:not([data-keyboard-hidden="true"])',
		);
		const tabBox = tab?.getBoundingClientRect();
		const deadVoidGapPx =
			phone &&
			tab &&
			tabBox &&
			tabBox.height > 0 &&
			tab.checkVisibility({ checkVisibilityCSS: true }) &&
			main &&
			frame
				? Math.max(
						0,
						Math.round(
							tabBox.top -
								Math.min(main.getBoundingClientRect().bottom, frame.getBoundingClientRect().bottom),
						),
					)
				: null;
		const cells = [
			...document.querySelectorAll(
				'table:is([aria-label="Members"],[aria-label="Pending invitations"],[aria-label="Invitations"]) :is(td,td button)',
			),
		].filter((element) => {
			const box = element.getBoundingClientRect();
			return (
				box.width > 0 &&
				box.height > 0 &&
				element.checkVisibility({ checkVisibilityCSS: true }) &&
				!element.closest('[hidden],[aria-hidden="true"]') &&
				/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(element.textContent.trim())
			);
		});
		const emails = cells.filter(
			(cell) => !cells.some((child) => child !== cell && cell.contains(child)),
		);
		const midWordEmailBreaks: LayoutObservation['midWordEmailBreaks'] = [];
		for (const email of emails) {
			const wordBreak = getComputedStyle(email).wordBreak;
			const walker = document.createTreeWalker(email, NodeFilter.SHOW_TEXT);
			const range = document.createRange();
			while (walker.nextNode()) {
				const segment = walker.currentNode.textContent?.trim();
				if (!segment) continue;
				range.selectNodeContents(walker.currentNode);
				const rectCount = range.getClientRects().length;
				if (wordBreak === 'break-all' || rectCount > 1)
					midWordEmailBreaks.push({
						text: email.textContent.trim(),
						segment,
						rectCount,
						wordBreak,
					});
			}
		}
		const loadedFamilies = [
			...new Set(
				Array.from(document.fonts)
					.filter((face) => face.status === 'loaded')
					.map((face) => face.family.replaceAll(/["']/gu, '').trim().toLowerCase()),
			),
		].toSorted();
		const webFontLoaded = {
			interLoaded: loadedFamilies.includes('inter'),
			jetbrainsMonoLoaded: loadedFamilies.includes('jetbrains mono'),
			loadedFamilies,
		};
		const targets: LayoutObservation['compactTouchTargets']['sample'] = [];
		let mobileChromeDensity: LayoutObservation['mobileChromeDensity'] = null;
		if (phone) {
			const viewportWidth = window.innerWidth;
			const viewportHeightPx = window.innerHeight;
			const chromeSelector = '[data-sb-top-bar],[data-sb-phone-tab-bar]';
			// Keep the browser callback self-contained when the CLI serializes it through tsx.
			const { visible } = {
				visible(this: void, element: Element): boolean {
					const rect = element.getBoundingClientRect();
					return (
						rect.width > 0 &&
						rect.height > 0 &&
						rect.bottom > 0 &&
						rect.right > 0 &&
						rect.top < viewportHeightPx &&
						rect.left < viewportWidth &&
						element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
						!element.closest('[hidden],[aria-hidden="true"]')
					);
				},
			};
			for (const element of document.querySelectorAll('button,a[href],[role="tab"]')) {
				if (!visible(element)) continue;
				const rect = element.getBoundingClientRect();
				const after = getComputedStyle(element, '::after');
				const expands =
					!['none', 'normal', ''].includes(after.content) &&
					(after.position === 'absolute' || after.position === 'fixed') &&
					after.width.endsWith('px') &&
					after.height.endsWith('px');
				const width = Math.max(rect.width, expands ? Number.parseFloat(after.width) : 0);
				const height = Math.max(rect.height, expands ? Number.parseFloat(after.height) : 0);
				const cx = rect.left + rect.width / 2;
				const cy = rect.top + rect.height / 2;
				const points = [
					{ pointX: cx - width / 2 + 1, pointY: cy },
					{ pointX: cx + width / 2 - 1, pointY: cy },
					{ pointX: cx, pointY: cy - height / 2 + 1 },
					{ pointX: cx, pointY: cy + height / 2 - 1 },
				];
				let hitTestMisses = 0;
				for (const { pointX, pointY } of points) {
					if (
						(pointX < 0 && rect.left < 0) ||
						(pointX >= viewportWidth && rect.right > viewportWidth) ||
						(pointY < 0 && rect.top < 0) ||
						(pointY >= viewportHeightPx && rect.bottom > viewportHeightPx)
					)
						continue;
					const hit = document.elementFromPoint(
						Math.max(0, Math.min(viewportWidth - 1, pointX)),
						Math.max(0, Math.min(viewportHeightPx - 1, pointY)),
					);
					if (hit && element.contains(hit)) continue;
					const chrome = hit?.closest(chromeSelector);
					const chromeRect =
						chrome && !chrome.contains(element) ? chrome.getBoundingClientRect() : null;
					const occludedByChrome =
						chromeRect !== null &&
						rect.left < chromeRect.right &&
						rect.right > chromeRect.left &&
						rect.top < chromeRect.bottom &&
						rect.bottom > chromeRect.top;
					if (!occludedByChrome) hitTestMisses += 1;
				}
				if (width < 44 || height < 44 || hitTestMisses > 0) {
					targets.push({
						width: Math.round(width),
						height: Math.round(height),
						visualWidth: Math.round(rect.width),
						visualHeight: Math.round(rect.height),
						hitTestMisses,
						label: (element.getAttribute('aria-label') ?? element.textContent).trim(),
					});
				}
			}
			const landmarks =
				main?.querySelectorAll('[data-sb-first-content]') ??
				document.querySelectorAll('[data-sb-view="sign-in-card"]');
			const first = [...landmarks].find(visible);
			const firstContentTopPx = first
				? Math.max(0, Math.round(first.getBoundingClientRect().top))
				: null;
			const interactive = 'button,a[href],input,select,textarea,[role="button"],[role="tab"]';
			const excluded =
				'[data-sb-action-footer],[role="status"],[role="dialog"],[role="alertdialog"],footer';
			const orphanRows: Element[] = [];
			// Walk from each control up to the first qualifying row. Ancestors cannot count it twice.
			for (const control of main?.querySelectorAll(interactive) ?? []) {
				if (!visible(control) || control.closest(excluded)) continue;
				const controlWidth = control.getBoundingClientRect().width;
				for (let row = control.parentElement; row && row !== main; row = row.parentElement) {
					const box = row.getBoundingClientRect();
					if (
						box.height < 24 ||
						box.width < viewportWidth * 0.6 ||
						controlWidth >= box.width * 0.5 ||
						getComputedStyle(row).display === 'inline'
					)
						continue;
					if ([...row.querySelectorAll(interactive)].filter(visible).length !== 1) break;
					const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
					let outsideText = false;
					while (walker.nextNode()) {
						const node = walker.currentNode;
						if (
							!node.textContent?.trim() ||
							control.contains(node) ||
							!node.parentElement ||
							!visible(node.parentElement)
						)
							continue;
						const range = document.createRange();
						range.selectNodeContents(node);
						if (range.getClientRects().length > 0) {
							outsideText = true;
							break;
						}
					}
					if (!outsideText) orphanRows.push(row);
					break;
				}
			}
			mobileChromeDensity = {
				firstContentTopPx,
				viewportHeightPx,
				chromeRatio: firstContentTopPx === null ? null : firstContentTopPx / viewportHeightPx,
				orphanActionRows: orphanRows.length,
			};
		}
		const copySlopFlags = [
			...new Set(
				document.body.innerText.match(/lorem ipsum|\bTODO:|\bundefined\b|\bNaN\b/giu) ?? [],
			),
		];
		return {
			turnstileOverhangPx,
			deadVoidGapPx,
			checkedEmails: emails.length,
			midWordEmailBreaks,
			webFontLoaded,
			mobileChromeDensity,
			compactTouchTargets: {
				count: targets.length,
				flaggedLabels: [...new Set(targets.map((target) => target.label))].toSorted(),
				sample: targets.slice(0, 12),
			},
			copySlopFlags,
		};
	});
	return layoutSchema.parse({ ...layout, ...details });
}

export async function scrollActiveOwner(
	page: Page,
	mobileWebKit: boolean,
): Promise<ScrollObservation> {
	const owner = await page.evaluateHandle(() => {
		const root = document.scrollingElement ?? document.documentElement;
		const main = document.querySelector('[data-sb-frame="switchboard-shell"] main[data-sb-main]');
		if (window.innerWidth < 640 || !main) return root;
		let deepest = main;
		let maxDepth = 0;
		for (const element of main.querySelectorAll('*')) {
			if (
				element.scrollHeight <= element.clientHeight + 40 ||
				!['auto', 'scroll'].includes(getComputedStyle(element).overflowY) ||
				!element.checkVisibility({ checkVisibilityCSS: true }) ||
				!element.clientWidth ||
				!element.clientHeight
			)
				continue;
			let depth = 0;
			for (
				let parent = element.parentElement;
				parent !== null && parent !== main;
				parent = parent.parentElement
			)
				depth += 1;
			if (depth + 1 > maxDepth) {
				deepest = element;
				maxDepth = depth + 1;
			}
		}
		return deepest;
	});
	try {
		const { scrollable, beforeScrollTop, centerX, centerY } = await owner.evaluate((element) => {
			const rect = element.getBoundingClientRect();
			return {
				scrollable: element.scrollHeight > element.clientHeight + 40,
				beforeScrollTop: element.scrollTop,
				centerX: (Math.max(0, rect.left) + Math.min(window.innerWidth, rect.right)) / 2,
				centerY: (Math.max(0, rect.top) + Math.min(window.innerHeight, rect.bottom)) / 2,
			};
		});
		if (mobileWebKit)
			await owner.evaluate((element) => element.scrollBy({ top: 320, behavior: 'instant' }));
		else if (scrollable) {
			await page.mouse.move(centerX, centerY);
			await page.mouse.wheel(0, 320);
		}
		await waitAnimationFrames(page, 2);
		const after = await owner.evaluate((element) => {
			const header = document.querySelector('header[data-sb-top-bar="phone"]');
			return {
				afterScrollTop: element.scrollTop,
				stickyHeaderOcclusionPx:
					window.innerWidth < 640 &&
					window.scrollY > 0 &&
					header &&
					header.checkVisibility({ checkVisibilityCSS: true })
						? Math.round(Math.abs(header.getBoundingClientRect().top))
						: null,
			};
		});
		const readings = { scrollable, beforeScrollTop, ...after };
		return mobileWebKit
			? {
					...readings,
					scrollMechanism: 'scrollBy',
					scrollChainingTrapped: null,
					scrollChainingNote: 'not-observable-on-mobile-webkit',
				}
			: {
					...readings,
					scrollMechanism: 'wheel',
					scrollChainingTrapped: scrollable && after.afterScrollTop <= beforeScrollTop,
					scrollChainingNote: null,
				};
	} finally {
		await owner.dispose();
	}
}

export async function restoreScroll(page: Page): Promise<void> {
	await page.evaluate(() => {
		const panes = 'main[data-sb-main],main[data-sb-main] *';
		const top = { top: 0, behavior: 'instant' } as const;
		return new Promise<void>((resolve, reject) => {
			let frames = 0;
			let stableFrames = 0;
			const scroll = {
				reset(): boolean {
					let moved = window.scrollY !== 0 || document.documentElement.scrollTop !== 0;
					if (frames === 0 || moved) window.scrollTo(top);
					for (const element of document.querySelectorAll(panes)) {
						if (element.scrollTop === 0) continue;
						moved = true;
						element.scrollTo(top);
					}
					return moved;
				},
				onFrame(this: void): void {
					// Wheel momentum can resume after a reset. Only untouched frames count.
					frames += 1;
					stableFrames = scroll.reset() ? 0 : stableFrames + 1;
					if (stableFrames === 4) resolve();
					else if (frames === 60)
						reject(new Error('Scroll position did not settle at zero within 60 frames'));
					else requestAnimationFrame(scroll.onFrame);
				},
			};
			scroll.reset();
			requestAnimationFrame(scroll.onFrame);
		});
	});
}
