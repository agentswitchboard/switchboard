// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
	LinkedAccounts,
	LinkedAccountsFallback,
	type LinkedAccountsPorts,
} from '#sign-in-core/pages/islands/linked-accounts';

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
		(candidate) => candidate.textContent === label,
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
	expect(rows()).toEqual(['GitHubLink GitHub', 'GoogleConnected']);
});

it('starts linking with the provider and a /me callback, never an ID token, then leaves for the provider', async () => {
	// Arrange
	const { ports, sent, assigned } = signIn({ accounts: linkedGoogle });
	await render(ports);
	await until('the accounts are listed', () => rows().some((row) => row.includes('Link GitHub')));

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
	await until('the accounts are listed', () => rows().some((row) => row.includes('Link GitHub')));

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
