import { createContext, Script } from 'node:vm';

import { navigateLocalBrowser } from '#sign-in-test-support/test-fixtures/browser-navigation';
import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { mountIsolatedSignInDom } from '#sign-in-test-support/test-fixtures/mount-isolated-sign-in-dom';

type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type PageEvent =
	| { readonly kind: 'navigate'; readonly url: string }
	| { readonly kind: 'document'; readonly html: string }
	| { readonly kind: 'refused'; readonly message: string };
export type ServedOwnerObservation =
	| {
			readonly kind: 'app-confirmed';
			readonly beforeSessionId: string;
			readonly afterSessionId: string;
	  }
	| { readonly kind: 'foreign-organization-refused'; readonly status: number };

/** Only browser I/O, external provider and authenticator inputs are controlled.
 * After the CLI's initial URL, every destination comes from a served island
 * or an actual HTTP redirect. No saved authorization URL repairs navigation. */
export function createServedOwnerBrowser(props: {
	readonly harness: Harness;
	readonly email: string;
	readonly organization?: { readonly name: string; readonly slug: string };
	readonly selection?: { readonly organizationId: string; readonly foreignOrganizationId: string };
	readonly initialSession?: 'confirmed';
	readonly observePage?: (url: URL, document: Document) => void;
	readonly observeBeforeSubmit?: (button: HTMLButtonElement) => void;
	readonly observeRequest?: (pathname: string, status: number) => void;
	readonly observeCallback?: (url: URL) => void;
	readonly observe: (observation: ServedOwnerObservation) => void;
}): (initialUrl: string) => Promise<readonly string[]> {
	const { harness } = props;
	let factorConfirmed = props.initialSession === 'confirmed';
	let foreignAttempted = false;
	let organizationSelected = false;
	const sensitiveValues: string[] = [];

	async function navigate(address: string, remaining: number): Promise<readonly string[]> {
		if (remaining <= 0) throw new Error('Served owner flow exceeded its navigation bound');
		const url = new URL(address, harness.issuer);
		if (url.origin !== new URL(harness.issuer).origin) {
			if (['127.0.0.1', 'localhost'].includes(url.hostname) && url.searchParams.has('code')) {
				const completed = await navigateLocalBrowser(url);
				if (!completed.ok) throw new Error('Original CLI loopback refused the page callback');
				props.observeCallback?.(url);
				sensitiveValues.push(url.searchParams.get('code') ?? '', harness.cookie());
				return sensitiveValues;
			}
			return navigate(
				harness.providerCallback('google', url, props.email, true).toString(),
				remaining - 1,
			);
		}
		const response = await harness.auth(url.toString(), {
			headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' },
		});
		const location = response.headers.get('location');
		if (location !== null && response.status >= 300 && response.status < 400)
			return navigate(new URL(location, url).toString(), remaining - 1);
		if (!response.ok || !response.headers.get('content-type')?.includes('text/html'))
			throw new Error(`Served owner navigation did not return a page (${response.status})`);
		return page(url.toString(), await response.text(), remaining - 1);
	}

	async function page(
		address: string,
		html: string,
		remaining: number,
	): Promise<readonly string[]> {
		if (remaining <= 0) throw new Error('Served owner flow exceeded its page bound');
		const currentUrl = new URL(address);
		if (currentUrl.pathname === '/owner-ready' && !currentUrl.searchParams.has('authorize'))
			throw new Error('Served factor flow lost the pending CLI authorization');

		let completion = Promise.withResolvers<PageEvent>();
		let navigationAttempts = 0;
		let authorizationAttempts = 0;
		const requests: Promise<unknown>[] = [];
		const statuses: { readonly path: string; readonly status: number }[] = [];

		function requestFromPage(url: URL, init?: RequestInit): Promise<Response> {
			if (url.pathname === '/api/auth/oauth2/authorize') authorizationAttempts += 1;
			return harness.auth(url.toString(), init);
		}

		async function browserFetch(
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response> {
			const rawUrl =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			let url = new URL(rawUrl, address);
			const pathname = url.pathname;
			const before =
				pathname === '/api/auth/two-factor/verify-totp'
					? await readCurrentBrowserSession({
							cookie: harness.cookie(),
							database: harness.database,
						})
					: null;
			let response = await requestFromPage(url, init);
			statuses.push({ path: pathname, status: response.status });
			props.observeRequest?.(pathname, response.status);
			if (pathname === '/api/auth/sign-in/social' && response.ok) factorConfirmed = false;
			if (pathname === '/api/auth/organization/set-active' && response.status === 200)
				organizationSelected = true;
			if (before !== null && (response.status === 200 || response.status === 303)) {
				const after = await readCurrentBrowserSession({
					cookie: harness.cookie(),
					database: harness.database,
				});
				factorConfirmed = true;
				props.observe({
					kind: 'app-confirmed',
					beforeSessionId: before.id,
					afterSessionId: after.id,
				});
			}
			async function follow(hops: number): Promise<void> {
				const location = response.headers.get('location');
				if (location === null || response.status < 300 || response.status >= 400) return;
				if (hops <= 0) throw new Error('Browser fetch exceeded its redirect bound');
				url = new URL(location, url);
				response = await requestFromPage(url);
				return follow(hops - 1);
			}
			await follow(10);
			return response;
		}

		function requestNavigation(url: string): void {
			navigationAttempts += 1;
			completion.resolve({ kind: 'navigate', url });
		}

		const scriptLocation = {
			assign: requestNavigation,
			replace: requestNavigation,
			reload: (): void => requestNavigation(address),
			get href(): string {
				return address;
			},
			set href(url: string) {
				requestNavigation(url);
			},
		};

		const mounted = await mountIsolatedSignInDom({
			html,
			url: address,
			location: scriptLocation,
			fetch(input, init): Promise<Response> {
				const pending = browserFetch(input, init);
				requests.push(pending);
				return pending;
			},
			turnstile: {
				render(_element, options): string {
					options.callback(
						harness.turnstile.issueToken({
							action: 'sign_in_social',
							hostname: new URL(harness.issuer).hostname,
							verdict: 'accepted',
						}),
					);
					return 'served-page-widget';
				},
				reset: (): void => undefined,
			},
		});
		const { document, dom } = mounted;

		function runInlinePreambles(): void {
			// Run injected statements before interacting with the Continue form.
			for (const script of document.scripts) {
				if (script.src) continue;
				const source = script.textContent ?? '';
				const importIndex = source.indexOf('import { mountSignInIslands }');
				const preamble =
					importIndex === -1
						? script.type === 'module'
							? ''
							: source
						: source.slice(0, importIndex);
				if (preamble.trim().length === 0) continue;
				const context = createContext({
					window: {
						get location(): typeof scriptLocation {
							return scriptLocation;
						},
						set location(url: string) {
							requestNavigation(url);
						},
						open(url = 'about:blank'): null {
							requestNavigation(url);
							return null;
						},
						addEventListener: dom.window.addEventListener.bind(dom.window),
						dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
					},
					document: {
						addEventListener: document.addEventListener.bind(document),
						querySelector: (selector: string): Element | null => document.querySelector(selector),
						querySelectorAll: (selector: string): NodeListOf<Element> =>
							document.querySelectorAll(selector),
						getElementById: (id: string): HTMLElement | null => document.getElementById(id),
						open: (): void => undefined,
						write: (content: string): void =>
							completion.resolve({ kind: 'document', html: content }),
						close: (): void => undefined,
					},
					get location(): typeof scriptLocation {
						return scriptLocation;
					},
					set location(url: string) {
						requestNavigation(url);
					},
				});
				new Script(preamble).runInContext(context);
			}
		}

		function readStatusMessage(): string {
			const alertDescription = document.querySelector('#status [data-slot="alert-description"]');
			if (alertDescription !== null && (alertDescription.textContent?.trim().length ?? 0) > 0) {
				return alertDescription.textContent.trim();
			}
			const statusElement = document.getElementById('status');
			return statusElement?.textContent?.trim() ?? '';
		}

		const observer = new dom.window.MutationObserver(() => {
			const message = readStatusMessage();
			if (message.length > 0) completion.resolve({ kind: 'refused', message });
		});

		async function drainRequests(settled = 0): Promise<void> {
			if (settled >= requests.length) return;
			const batch = requests.slice(settled);
			const nextSettled = requests.length;
			await Promise.allSettled(batch);
			await mounted.flush();
			await drainRequests(nextSettled);
		}

		async function assertNoPrematureAction(): Promise<void> {
			await drainRequests();
			if (navigationAttempts !== 0)
				throw new Error('Served owner page attempted navigation before form submission');
			if (authorizationAttempts !== 0)
				throw new Error('Served owner page attempted authorization before form submission');
		}

		async function submitForm(
			form: HTMLFormElement,
			button: HTMLButtonElement,
		): Promise<PageEvent> {
			await assertNoPrematureAction();
			props.observeBeforeSubmit?.(button);
			completion = Promise.withResolvers<PageEvent>();
			form.requestSubmit(button);
			const event = await completion.promise;
			await drainRequests();
			return event;
		}

		function formById(id: string): HTMLFormElement {
			const form = document.getElementById(id);
			if (!(form instanceof dom.window.HTMLFormElement))
				throw new Error('Served owner form is missing');
			return form;
		}

		function buttonByText(label: string): HTMLButtonElement | null {
			for (const candidate of document.querySelectorAll('button')) {
				if (
					candidate instanceof dom.window.HTMLButtonElement &&
					candidate.textContent?.includes(label)
				) {
					return candidate;
				}
			}
			return null;
		}

		async function interactWithPage(): Promise<PageEvent> {
			const currentStep = document.querySelector('[aria-current="step"] h2')?.textContent;
			const factorStepCurrent = currentStep === 'Your second factor';
			if (
				props.selection !== undefined &&
				!organizationSelected &&
				currentUrl.pathname === '/owner-ready' &&
				!factorStepCurrent &&
				document.getElementById('choose-organization') === null
			) {
				throw new Error('Served organization chooser is missing');
			}

			props.observePage?.(currentUrl, document);

			let event: PageEvent;
			if (document.getElementById('sign-in-captcha') !== null) {
				const googleButton = buttonByText('Continue with Google');
				if (googleButton === null) throw new Error('Served social button is missing');
				await assertNoPrematureAction();
				props.observeBeforeSubmit?.(googleButton);
				completion = Promise.withResolvers<PageEvent>();
				googleButton.click();
				event = await completion.promise;
				await drainRequests();
			} else if (
				!factorConfirmed &&
				document.querySelector('[data-sb-view="factor-setup"]') !== null
			) {
				await assertNoPrematureAction();
				const appTab = [...document.querySelectorAll('[role="tab"]')].find((tab) =>
					tab.textContent?.includes('Authenticator App'),
				);
				if (appTab instanceof dom.window.HTMLButtonElement) {
					appTab.click();
					await mounted.flush();
				}
				const startButton = buttonByText('Set up authenticator app');
				if (startButton !== null) {
					startButton.click();
					await drainRequests();
				}
				const uri = document.getElementById('totp-uri')?.textContent;
				if (!uri) throw new Error('Served TOTP enrollment URI is missing');
				harness.totpAuthenticator.observeEnrollment(props.email, {
					method: 'totp',
					totpURI: uri,
					backupCodes: [...document.querySelectorAll('li code')].map(
						(element) => element.textContent,
					),
				});
				const otpInput = document.querySelector('input[autocomplete="one-time-code"]');
				if (!(otpInput instanceof dom.window.HTMLInputElement))
					throw new Error('Served TOTP code input is missing');
				mounted.setInputValue(otpInput, await harness.totpAuthenticator.currentCode(props.email));
				await drainRequests();
				const savedButton = buttonByText("I've saved my recovery codes");
				if (savedButton === null)
					throw new Error('Served recovery-code acknowledgment button is missing');
				completion = Promise.withResolvers<PageEvent>();
				savedButton.click();
				event = await completion.promise;
				await drainRequests();
			} else if (!factorConfirmed && document.getElementById('step-up') !== null) {
				await assertNoPrematureAction();
				// The step-up shows one method at a time; where a passkey leads, the app code is one
				// switch away.
				const switchToAppCode = document.querySelector('[data-sb-step-up-switch="app"]');
				if (
					document.getElementById('step-up-app') === null &&
					switchToAppCode instanceof dom.window.HTMLButtonElement
				) {
					switchToAppCode.click();
					await mounted.flush();
				}
				const stepUpForm = formById('step-up-app');
				const otpInput = stepUpForm.querySelector('input[autocomplete="one-time-code"]');
				if (!(otpInput instanceof dom.window.HTMLInputElement))
					throw new Error('Served step-up code input is missing');
				completion = Promise.withResolvers<PageEvent>();
				mounted.setInputValue(otpInput, await harness.totpAuthenticator.currentCode(props.email));
				event = await completion.promise;
				await drainRequests();
			} else if (document.getElementById('create-organization') !== null) {
				const form = formById('create-organization');
				const nameValue = props.organization?.name;
				const slugValue = props.organization?.slug;
				if (nameValue === undefined || slugValue === undefined)
					throw new Error('Served organization creation input is missing');
				const nameInput = form.querySelector('input[name="organizationName"]');
				if (!(nameInput instanceof dom.window.HTMLInputElement))
					throw new Error('Served organization creation input is missing');
				mounted.setInputValue(nameInput, nameValue);
				await mounted.flush();
				const editHandle = buttonByText('Edit handle');
				if (editHandle !== null) {
					editHandle.click();
					await mounted.flush();
				}
				const slugInput = form.querySelector('input[name="organizationSlug"]');
				if (!(slugInput instanceof dom.window.HTMLInputElement))
					throw new Error('Served organization creation input is missing');
				mounted.setInputValue(slugInput, slugValue);
				await mounted.flush();
				const submitButton = form.querySelector('button[type="submit"]');
				if (!(submitButton instanceof dom.window.HTMLButtonElement))
					throw new Error('Served owner form has no submit button');
				event = await submitForm(form, submitButton);
			} else if (
				props.selection !== undefined &&
				document.getElementById('choose-organization') !== null
			) {
				const form = formById('choose-organization');
				const selection = props.selection;
				const membershipRow = [
					...form.querySelectorAll('button[type="submit"][name="organizationId"]'),
				].find(
					(row) =>
						row instanceof dom.window.HTMLButtonElement && row.value === selection.organizationId,
				);
				if (!(membershipRow instanceof dom.window.HTMLButtonElement))
					throw new Error('Served organization chooser membership row is missing');
				if (!foreignAttempted) {
					foreignAttempted = true;
					const foreignRow = membershipRow.cloneNode(true);
					if (!(foreignRow instanceof dom.window.HTMLButtonElement))
						throw new Error('Served organization chooser row could not be cloned');
					foreignRow.value = selection.foreignOrganizationId;
					form.appendChild(foreignRow);
					const refusal = await submitForm(form, foreignRow);
					foreignRow.remove();
					const response = statuses.findLast(
						(item) => item.path === '/api/auth/organization/set-active',
					);
					if (response?.status !== 403)
						throw new Error('Native membership boundary did not refuse the foreign organization');
					props.observe({ kind: 'foreign-organization-refused', status: response.status });
					if (refusal.kind === 'navigate') return refusal;
				}
				event = await submitForm(form, membershipRow);
			} else {
				const form = document.querySelector('#owner-sign-in');
				if (!(form instanceof dom.window.HTMLFormElement))
					throw new Error('Served Continue form is missing');
				const submitButton = form.querySelector('button[type="submit"]');
				if (!(submitButton instanceof dom.window.HTMLButtonElement))
					throw new Error('Served owner form has no submit button');
				event = await submitForm(form, submitButton);
			}

			return event;
		}

		let event: PageEvent;
		try {
			runInlinePreambles();
			observer.observe(document.body, { childList: true, subtree: true, characterData: true });
			event = await interactWithPage();
		} finally {
			observer.disconnect();
			await mounted.close();
		}
		if (event.kind === 'refused')
			throw new Error(event.message || 'Served owner form refused the flow');
		if (event.kind === 'document') return page(address, event.html, remaining - 1);
		return navigate(event.url, remaining - 1);
	}
	return (initialUrl): Promise<readonly string[]> => {
		harness.useBrowser(props.email);
		if (props.initialSession === undefined) harness.clearBrowserSession();
		return navigate(initialUrl, 20);
	};
}
