// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
	LinkedAccounts,
	type LinkedAccountsPorts,
} from '#sign-in-core/pages/islands/linked-accounts';
import { LinkedAccountsFallback } from '#sign-in-core/pages/islands/linked-accounts-card';

let root: Root;
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	document.body.replaceChildren();
	const container = document.createElement('div');
	document.body.append(container);
	root = createRoot(container);
});
afterEach(async () => {
	await React.act(async (): Promise<void> => {
		root.unmount();
	});
	vi.unstubAllGlobals();
});

interface SentRequest {
	readonly path: string;
	readonly method: string | undefined;
	readonly credentials: RequestCredentials | undefined;
	readonly body: unknown;
}

/** Sign-in's two account routes, scripted. */
function signIn(script: {
	readonly accounts: () => Promise<Response>;
	readonly link?: () => Promise<Response>;
}): {
	readonly ports: LinkedAccountsPorts;
	readonly sent: SentRequest[];
	readonly assigned: string[];
} {
	const sent: SentRequest[] = [];
	const assigned: string[] = [];
	return {
		sent,
		assigned,
		ports: {
			fetch: async (path: string, init: RequestInit): Promise<Response> => {
				sent.push({
					path,
					method: init.method,
					credentials: init.credentials,
					body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
				});
				if (path === '/api/auth/list-accounts') return script.accounts();
				return (
					script.link?.() ??
					Response.json({ url: 'https://github.example.invalid/authorize', redirect: true })
				);
			},
			assign: (url: string): void => {
				assigned.push(url);
			},
		},
	};
}
const linkedGoogle = (): Promise<Response> =>
	Promise.resolve(
		Response.json([{ id: 'a1', providerId: 'google', accountId: 'g-1', userId: 'u-1' }]),
	);

async function render(ports: LinkedAccountsPorts): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(React.createElement(LinkedAccounts, { ports }));
	});
}
/** Lets chained replies run, one act-wrapped microtask turn at a time. */
async function until(description: string, condition: () => boolean, turns = 100): Promise<void> {
	if (condition()) return;
	if (turns === 0) throw new Error(`Never happened: ${description}`);
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	await until(description, condition, turns - 1);
}
function rows(): string[] {
	return Array.from(
		document.querySelectorAll('ul[aria-label="Linked accounts"] li'),
		(row) => row.textContent ?? '',
	);
}
function button(label: string): HTMLButtonElement {
	const found = Array.from(document.querySelectorAll('button')).find(
		(candidate) =>
			candidate.getAttribute('aria-label') === label || candidate.textContent === label,
	);
	if (found === undefined) throw new Error(`Missing button: ${label}`);
	return found;
}

it('renders the same fixed-height loading rows as the server fallback until the list answers', async () => {
	// Arrange
	const held = Promise.withResolvers<Response>();
	const { ports, sent } = signIn({ accounts: () => held.promise });
	const fallbackRowClasses = (() => {
		const fallback = document.createElement('div');
		fallback.innerHTML = renderToStaticMarkup(React.createElement(LinkedAccountsFallback));
		return Array.from(fallback.querySelectorAll('li'), (row) => row.className);
	})();

	// Act
	await render(ports);
	const loadingRowClasses = Array.from(document.querySelectorAll('li'), (row) => row.className);
	const checking = Array.from(document.querySelectorAll('[aria-label^="Checking "]'), (pill) =>
		pill.getAttribute('aria-label'),
	);
	await React.act(async (): Promise<void> => {
		held.resolve(await linkedGoogle());
	});
	await until('the accounts are listed', () => rows().some((row) => row.includes('Connected')));
	const loadedRowClasses = Array.from(document.querySelectorAll('li'), (row) => row.className);

	// Assert
	expect(checking).toEqual(['Checking GitHub', 'Checking Google']);
	expect(loadingRowClasses).toEqual(fallbackRowClasses);
	expect(loadedRowClasses).toEqual(loadingRowClasses);
	expect(loadingRowClasses.every((classes) => classes.includes('h-11'))).toBe(true);
	expect(sent[0]).toEqual({
		path: '/api/auth/list-accounts',
		method: 'GET',
		credentials: 'same-origin',
		body: null,
	});
});

it('shows a linked provider as connected and offers to link the other', async () => {
	// Arrange
	const { ports } = signIn({ accounts: linkedGoogle });

	// Act
	await render(ports);
	await until('the accounts are listed', () => rows().some((row) => row.includes('Connected')));

	// Assert
	expect(rows()).toEqual(['GitHubLinkNot linked', 'GoogleConnected']);
});

it('starts linking with the provider and a /me callback, never an ID token, then leaves for the provider', async () => {
	// Arrange
	const { ports, sent, assigned } = signIn({ accounts: linkedGoogle });
	await render(ports);
	await until('the accounts are listed', () => rows().some((row) => row.includes('Not linked')));

	// Act
	await React.act(async (): Promise<void> => {
		button('Link GitHub').click();
	});
	await until('the page left for the provider', () => assigned.length === 1);

	// Assert
	expect(sent[1]).toEqual({
		path: '/api/auth/link-social',
		method: 'POST',
		credentials: 'same-origin',
		body: { provider: 'github', callbackURL: '/me' },
	});
	expect(assigned).toEqual(['https://github.example.invalid/authorize']);
	expect(button('Link GitHub').disabled).toBe(true);
});

it.each([
	{
		ending: 'sign-in refuses the link',
		link: (): Promise<Response> =>
			Promise.resolve(Response.json({ error: 'not-allowed' }, { status: 403 })),
	},
	{
		ending: 'the answer has no redirect',
		link: (): Promise<Response> => Promise.resolve(Response.json({ status: true })),
	},
	{
		ending: 'the network fails',
		link: (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch')),
	},
])('shows an inline error and stays on the page when $ending', async ({ link }) => {
	// Arrange
	const { ports, assigned } = signIn({ accounts: linkedGoogle, link });
	await render(ports);
	await until('the accounts are listed', () => rows().some((row) => row.includes('Not linked')));

	// Act
	await React.act(async (): Promise<void> => {
		button('Link GitHub').click();
	});
	await until('the failure is shown', () => document.querySelector('[role="alert"]') !== null);

	// Assert
	expect(document.querySelector('[role="alert"]')?.textContent).toBe(
		"Couldn't start linking that account. Try again.",
	);
	expect(assigned).toEqual([]);
	expect(button('Link GitHub').disabled).toBe(false);
});

it.each(['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>'])(
	'never follows a redirect to %s',
	async (url) => {
		// Arrange
		const { ports, assigned } = signIn({
			accounts: linkedGoogle,
			link: (): Promise<Response> => Promise.resolve(Response.json({ url, redirect: true })),
		});
		await render(ports);
		await until('the accounts are listed', () => rows().some((row) => row.includes('Not linked')));

		// Act
		await React.act(async (): Promise<void> => {
			button('Link GitHub').click();
		});
		await until('the failure is shown', () => document.querySelector('[role="alert"]') !== null);

		// Assert
		expect(assigned).toEqual([]);
		expect(document.querySelector('[role="alert"]')?.textContent).toBe(
			"Couldn't start linking that account. Try again.",
		);
	},
);

/** Sign-in refuses the first link for a stale factor, then answers the provider's address. */
function staleFactorThenRedirect(): () => Promise<Response> {
	let asked = 0;
	return (): Promise<Response> => {
		asked += 1;
		return Promise.resolve(
			asked === 1
				? Response.json(
						{ code: 'SECOND_FACTOR_REQUIRED', message: 'secondFactorRequired' },
						{ status: 403 },
					)
				: Response.json({ url: 'https://github.example.invalid/authorize', redirect: true }),
		);
	};
}
function linkRequests(sent: readonly SentRequest[]): SentRequest[] {
	return sent.filter((request) => request.path === '/api/auth/link-social');
}
async function clickLinkGitHub(): Promise<void> {
	await until('the accounts are listed', () => rows().some((row) => row.includes('Not linked')));
	await React.act(async (): Promise<void> => {
		button('Link GitHub').click();
	});
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	await until('the confirmation is shown', () => document.getElementById('step-up') !== null);
}

it.each(['app code', 'passkey'] as const)(
	'when sign-in needs a recent factor, a confirmed %s asks to link once more and leaves for the provider',
	async (method) => {
		// Arrange
		const verified: unknown[] = [];
		const scripted = signIn({ accounts: linkedGoogle, link: staleFactorThenRedirect() });
		await render({
			...scripted.ports,
			verifySecondFactor: async (factor): Promise<boolean> => {
				verified.push(factor);
				return true;
			},
			confirmPasskey: async (): Promise<boolean> => {
				verified.push('passkey');
				return true;
			},
		});
		await clickLinkGitHub();

		// The passkey is offered first; the app code is one switch away.
		expect(document.getElementById('step-up-passkey')).not.toBeNull();
		expect(document.getElementById('step-up-app')).toBeNull();
		if (method === 'app code') {
			await React.act(async (): Promise<void> => {
				document.querySelector<HTMLButtonElement>('[data-sb-step-up-switch="app"]')?.click();
			});
			expect(document.getElementById('step-up-passkey')).toBeNull();
		}

		// Act
		await React.act(async (): Promise<void> => {
			if (method === 'passkey') {
				document.querySelector<HTMLButtonElement>('#step-up-passkey')?.click();
				return;
			}
			const code = document.querySelector<HTMLInputElement>('#step-up-app-code');
			if (code !== null) code.value = '123456';
			document.querySelector<HTMLFormElement>('#step-up-app')?.requestSubmit();
		});
		await until('the page left for the provider', () => scripted.assigned.length === 1);

		// Assert
		expect(verified).toEqual(
			method === 'passkey' ? ['passkey'] : [{ factor: 'app', code: '123456' }],
		);
		const requests = linkRequests(scripted.sent);
		expect(requests).toHaveLength(2);
		expect(requests[1]?.body).toEqual({ provider: 'github', callbackURL: '/me' });
		expect(scripted.assigned).toEqual(['https://github.example.invalid/authorize']);
		expect(document.getElementById('step-up')).toBeNull();
	},
);

it('cancelling the confirmation asks nothing more and lets the person try again', async () => {
	// Arrange
	const scripted = signIn({ accounts: linkedGoogle, link: staleFactorThenRedirect() });
	await render({ ...scripted.ports, verifySecondFactor: async (): Promise<boolean> => true });
	await clickLinkGitHub();

	// Act
	await React.act(async (): Promise<void> => {
		document.querySelector<HTMLButtonElement>('#step-up-cancel')?.click();
	});
	await until('the cancel settled', () => document.querySelector('[role="alert"]') !== null);

	// Assert
	expect(document.getElementById('step-up')).toBeNull();
	expect(document.querySelector('[role="alert"]')?.textContent).toBe(
		'Not confirmed; account linking was cancelled.',
	);
	expect(linkRequests(scripted.sent)).toHaveLength(1);
	expect(scripted.assigned).toEqual([]);
	expect(button('Link GitHub').disabled).toBe(false);
});

it('without a way to confirm, a stale factor ends the link with an inline error and no prompt', async () => {
	// Arrange
	const scripted = signIn({ accounts: linkedGoogle, link: staleFactorThenRedirect() });
	await render(scripted.ports);
	await until('the accounts are listed', () => rows().some((row) => row.includes('Not linked')));

	// Act
	await React.act(async (): Promise<void> => {
		button('Link GitHub').click();
	});
	await until('the failure is shown', () => document.querySelector('[role="alert"]') !== null);

	// Assert
	expect(document.getElementById('step-up')).toBeNull();
	expect(linkRequests(scripted.sent)).toHaveLength(1);
	expect(scripted.assigned).toEqual([]);
});

it.each([
	{
		ending: 'refuses the list',
		accounts: (): Promise<Response> => Promise.resolve(new Response(null, { status: 401 })),
	},
	{
		ending: 'answers an unexpected shape',
		accounts: (): Promise<Response> => Promise.resolve(Response.json({ accounts: [] })),
	},
	{
		ending: 'is unreachable',
		accounts: (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch')),
	},
])(
	'says each provider is unavailable, offering no link, when sign-in $ending',
	async ({ accounts }) => {
		// Arrange
		const { ports } = signIn({ accounts });

		// Act
		await render(ports);
		await until('the list settled', () => rows().every((row) => row.includes('Unavailable')));

		// Assert
		expect(rows()).toEqual(['GitHubUnavailable', 'GoogleUnavailable']);
		expect(document.querySelectorAll('button')).toHaveLength(0);
	},
);
