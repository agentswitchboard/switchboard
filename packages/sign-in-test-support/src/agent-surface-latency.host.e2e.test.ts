import { chromium, type Page } from 'playwright';
import { expect, it } from 'vitest';

const configuredOrigin = process.env.AGENT_SURFACE_LATENCY_ORIGIN?.trim();
const asks = [
	'Summarize my pending approvals.',
	'How do I open the People page?',
	'What does an owner do?',
	'Explain how to review a machine login.',
	'How can I see my workspaces?',
	'What do you know about this page?',
	'What happens when I decline a request?',
	'How can I tell which approvals are waiting?',
	'Which requests need my attention?',
	'What can you help me with here?',
	'How do I check the current organization?',
	'What does it mean when a request expires?',
	'How can I review a workspace?',
	'What is a passkey for?',
	'How do I find my security settings?',
	'Which page shows organization members?',
	'Explain the difference between a draft and a submitted request.',
	'How can I review my account?',
	'What is a workspace used for?',
	'What should I check before approving a request?',
];

// Both timestamps use this document's timeline. An animation frame after visible output
// gives the browser a paint opportunity. Headers, the prompt and an empty card do not qualify.
async function measureAsk(page: Page, prompt: string): Promise<number | null> {
	await page.locator('[data-sb-agent-trigger]:visible').first().waitFor();
	await page.keyboard.press('Control+k');
	const surface = page.locator('[data-agent-surface]');
	const input = surface.getByRole('combobox', { name: 'Ask Switchboard' });
	await input.fill(prompt);
	expect(await surface.locator('[data-agent-turn]').count()).toBe(0);
	await input.evaluate((element) => {
		document.documentElement.setAttribute('data-agent-measuring', '');
		element.addEventListener(
			'keydown',
			(event) => {
				if (!(event instanceof KeyboardEvent) || event.key !== 'Enter') return;
				const start = event.timeStamp;
				function visible(node: Element): boolean {
					const rect = node.getBoundingClientRect();
					return (
						rect.width > 0 &&
						rect.height > 0 &&
						rect.bottom > 0 &&
						rect.right > 0 &&
						rect.top < innerHeight &&
						rect.left < innerWidth &&
						node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
					);
				}
				function sample(now: number): void {
					const reply = document.querySelector('[data-agent-reply]');
					const field = Array.from(
						document.querySelectorAll(
							'[data-agent-task-card] input,[data-agent-task-card] textarea',
						),
					).some(
						(node) =>
							(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
							node.value.length > 0 &&
							visible(node),
					);
					if (
						document.visibilityState === 'visible' &&
						((reply &&
							visible(reply) &&
							Array.from(reply.childNodes).some(
								(child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
							)) ||
							field)
					) {
						requestAnimationFrame((paint) =>
							element.setAttribute('data-first-output-ms', String(paint - start)),
						);
					} else if (now - start >= 2000) {
						element.setAttribute('data-first-output-ms', 'miss');
					} else requestAnimationFrame(sample);
				}
				requestAnimationFrame(sample);
			},
			{ once: true },
		);
		element.removeAttribute('data-first-output-ms');
	});
	const submitted = page.waitForRequest(
		(request) =>
			request.method() === 'POST' && new URL(request.url()).pathname === '/api/ui/compose',
	);
	await input.press('Enter');
	await submitted;
	// A go-to-page action can replace the document even at the same pathname. No observed
	// paint before that boundary counts as a miss, never as a fast response.
	const sample = await page.waitForFunction(() => {
		if (!document.documentElement.hasAttribute('data-agent-measuring')) return 'navigated';
		return document.querySelector('[data-first-output-ms]')?.getAttribute('data-first-output-ms');
	});
	const value = await sample.jsonValue();
	if (value !== 'navigated') {
		await page.waitForFunction(
			() => {
				if (!document.documentElement.hasAttribute('data-agent-measuring')) return true;
				const buttons = Array.from(
					document.querySelectorAll<HTMLButtonElement>('[data-agent-surface] button'),
				);
				if (buttons.some((button) => button.textContent?.trim() === 'Stop')) return false;
				const cancel = buttons.find(
					(button) => button.textContent?.trim() === 'Cancel' && !button.disabled,
				);
				if (!cancel) return false;
				cancel.click();
				return true;
			},
			undefined,
			{ timeout: 65_000 },
		);
		await page.waitForFunction(
			() =>
				!document.documentElement.hasAttribute('data-agent-measuring') ||
				(document.querySelector('[data-agent-openness="folded"]') !== null &&
					document.querySelector('[data-agent-turn]') === null),
		);
	}
	await page.waitForLoadState('domcontentloaded');
	return !value || value === 'miss' || value === 'navigated' ? null : Number(value);
}

it('hosted agent latency from Enter to painted output (requires AGENT_SURFACE_LATENCY_ORIGIN)', async (context) => {
	if (!configuredOrigin)
		return context.skip('No hosted test origin configured. V10 is unverified.');
	const origin = new URL(configuredOrigin);
	if (
		origin.protocol !== 'https:' ||
		origin.username ||
		origin.password ||
		origin.pathname !== '/' ||
		origin.search ||
		origin.hash
	)
		throw new Error('Use an HTTPS origin for the approved hosted test organization.');
	const browser = await chromium.launch({ headless: false });
	try {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(new URL('/approvals', origin).href);
		// The operator signs into the approved test organization in this fresh context.
		await page.locator('[data-sb-agent-trigger]:visible').first().waitFor({ timeout: 180_000 });
		if (new URL(page.url()).origin !== origin.origin)
			throw new Error('Unexpected signed-in origin.');
		await page.goto(new URL('/approvals', origin).href);
		const measurements: (number | null)[] = [];
		for (const prompt of asks) {
			if (new URL(page.url()).origin !== origin.origin)
				throw new Error('Agent left the test origin.');
			measurements.push(await measureAsk(page, prompt));
		}
		const hits = measurements.filter((ms) => ms !== null && ms >= 0 && ms <= 2000).length;
		process.stdout.write(
			JSON.stringify({ event: 'agent-surface-latency', measurements, hits }) + '\n',
		);
		expect(measurements).toHaveLength(20);
		expect(hits).toBeGreaterThanOrEqual(15);
	} finally {
		await browser.close();
	}
});
