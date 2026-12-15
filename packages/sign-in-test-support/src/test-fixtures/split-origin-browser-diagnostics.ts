import type { BrowserContext, ConsoleMessage, Page, Response } from 'playwright';
import { z } from 'zod';

function diagnosticText(value: string): string {
	return value.replace(/https?:\/\/[^\s)]+/gu, (raw) => {
		const url = URL.parse(raw);
		return url === null ? '[url]' : url.origin + url.pathname;
	});
}

/** Reports only paths/statuses and public error codes, never cookies or OAuth query values. */
export async function withSplitOriginBrowserDiagnostics(
	context: BrowserContext,
	exercise: () => Promise<void>,
): Promise<void> {
	const failure = Promise.withResolvers<never>();
	void failure.promise.catch(() => undefined);
	const removeListeners: (() => void)[] = [];
	const report = (event: string, detail: object): void => {
		process.stdout.write(
			JSON.stringify({ event: 'split-origin-browser-' + event, ...detail }) + '\n',
		);
	};
	function observePage(page: Page): void {
		const onPageError = (error: Error): void => {
			const message = diagnosticText(error.message);
			report('pageerror', { message });
			failure.reject(new Error('Browser pageerror: ' + message));
		};
		const consoleError = (message: ConsoleMessage): void => {
			if (message.type() !== 'error') return;
			const text = diagnosticText(message.text());
			report('console-error', { message: text });
			// HTTP refusal probes and document teardown have explicit network assertions.
			if (
				!text.startsWith('Failed to load resource:') &&
				!/WebSocket.*closed before the connection is established/u.test(text)
			)
				failure.reject(new Error('Browser console error: ' + text));
		};
		async function recordResponse(response: Response): Promise<void> {
			const pathname = new URL(response.url()).pathname;
			if (
				!pathname.startsWith('/api/auth/passkey/') &&
				!pathname.startsWith('/api/auth/oauth2/') &&
				!pathname.startsWith('/auth/')
			)
				return;
			const status = response.status();
			report('http', { method: response.request().method(), path: pathname, status });
			if (status < 400) return;
			const publicCode = z
				.string()
				.max(80)
				.regex(/^[A-Za-z0-9_-]+$/u);
			const parsed = z
				.object({ code: publicCode.optional(), error: publicCode.optional() })
				.safeParse(await response.json().catch(() => null));
			const code = parsed.success ? (parsed.data.code ?? parsed.data.error) : undefined;
			if (code !== undefined) report('http-error', { path: pathname, status, code });
			if (pathname.startsWith('/api/auth/passkey/') || response.request().isNavigationRequest())
				failure.reject(
					new Error(
						`Authentication HTTP failure: ${status} ${pathname}${code === undefined ? '' : ' ' + code}`,
					),
				);
		}
		const onResponse = (response: Response): void => {
			void recordResponse(response).catch((error: unknown) => {
				failure.reject(error);
			});
		};
		page.on('pageerror', onPageError);
		page.on('console', consoleError);
		page.on('response', onResponse);
		removeListeners.push(() => {
			page.off('pageerror', onPageError);
			page.off('console', consoleError);
			page.off('response', onResponse);
		});
	}
	for (const page of context.pages()) observePage(page);
	context.on('page', observePage);
	try {
		await Promise.race([exercise(), failure.promise]);
	} finally {
		context.off('page', observePage);
		for (const remove of removeListeners) remove();
	}
}

/** WebAuthn errors caught by the UI surface as an alert rather than a pageerror. */
export function waitForSplitOriginPasskeyRegistration(page: Page): Promise<Response> {
	const response = page.waitForResponse(
		(candidate) => new URL(candidate.url()).pathname === '/api/auth/passkey/verify-registration',
	);
	const refused = page
		.getByText(/That passkey change didn't complete\./u)
		.waitFor()
		.then((): never => {
			throw new Error(
				'Passkey registration was refused by the browser ceremony; the Security alert is visible.',
			);
		});
	const observed = Promise.race([response, refused]);
	void observed.catch(() => undefined);
	return observed;
}
