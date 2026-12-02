import { organization } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { mountIsolatedSignInDom } from '#sign-in-test-support/test-fixtures/mount-isolated-sign-in-dom';
import {
	signInPeopleBrowser,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
const ownerEmail = 'owner@example.invalid';
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;

async function ownerPage(harness: Harness): Promise<string> {
	const response = await harness.auth('/owner-ready');
	expect(response.status).toBe(200);
	return response.text();
}

async function expectOrganizationSetupFirst(harness: Harness): Promise<void> {
	const mounted = await mountIsolatedSignInDom({
		html: await ownerPage(harness),
		url: new URL('/owner-ready', harness.issuer).toString(),
	});
	try {
		expect(mounted.document.getElementById('create-organization')).toBeNull();
		expect(mounted.document.body.textContent).toContain('Set up your authenticator app first');
		const headings = [...mounted.document.querySelectorAll('h2')].map(
			(heading) => heading.textContent,
		);
		expect(headings[0]).toBe('Your second factor');
		expect(headings.indexOf('Your second factor')).toBeLessThan(
			headings.indexOf('Create your organization'),
		);
	} finally {
		await mounted.close();
	}
}

/** Runs the delivered island and native HTTP endpoint; only browser I/O is controlled. */
async function submitOrganizationPage(props: {
	readonly harness: Harness;
	readonly html: string;
	readonly slug: string;
}): Promise<{
	readonly message: string;
	readonly status: number;
	readonly code: string | undefined;
	readonly reloaded: boolean;
	/** Whether the page offered its confirm-again action, and whether that action reloaded. */
	readonly confirmAgain: 'not-offered' | 'offered-and-reloads' | 'offered-without-reload';
}> {
	const pageUrl = new URL('/owner-ready', props.harness.issuer).toString();
	const completed = Promise.withResolvers<boolean>();
	let reloads = 0;
	const responses: { status: number; code: string | undefined }[] = [];
	const mounted = await mountIsolatedSignInDom({
		html: props.html,
		url: pageUrl,
		location: {
			href: pageUrl,
			assign: (): void => undefined,
			replace: (): void => undefined,
			reload: (): void => {
				reloads += 1;
				completed.resolve(true);
			},
		},
		fetch: async (input, init): Promise<Response> => {
			const url =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const response = await props.harness.auth(url, init);
			const body = z
				.looseObject({ code: z.string().optional() })
				.parse(await response.clone().json());
			responses.push({ status: response.status, code: body.code });
			return response;
		},
	});
	const { document } = mounted;
	const observer = new mounted.dom.window.MutationObserver(() => {
		const statusText = document.getElementById('status')?.textContent ?? '';
		if (statusText.length > 0) completed.resolve(false);
	});
	observer.observe(document.body, { childList: true, subtree: true, characterData: true });
	try {
		const form = document.getElementById('create-organization');
		if (!(form instanceof mounted.dom.window.HTMLFormElement))
			throw new Error('Confirmed owner form is missing');
		const nameInput = form.querySelector('input[name="organizationName"]');
		if (!(nameInput instanceof mounted.dom.window.HTMLInputElement))
			throw new Error('Organization name field is missing');
		mounted.setInputValue(nameInput, 'Page organization');
		await mounted.flush();
		const editHandle = [...form.querySelectorAll('button')].find(
			(btn) => btn.textContent?.trim() === 'Edit handle',
		);
		if (editHandle instanceof mounted.dom.window.HTMLButtonElement) {
			editHandle.click();
			await mounted.flush();
		}
		const slugInput = form.querySelector('input[name="organizationSlug"]');
		if (!(slugInput instanceof mounted.dom.window.HTMLInputElement))
			throw new Error('Organization slug field is missing');
		mounted.setInputValue(slugInput, props.slug);
		await mounted.flush();
		const button = form.querySelector('button[type="submit"]');
		if (!(button instanceof mounted.dom.window.HTMLButtonElement))
			throw new Error('Organization action is missing');
		form.requestSubmit(button);
		const reloaded = await completed.promise;
		await mounted.flush();
		const response = responses[0];
		if (response === undefined) throw new Error('Organization request was not observed');
		const message =
			document.querySelector('#status [data-slot="alert-description"]')?.textContent ??
			document.getElementById('status')?.textContent ??
			'';
		const action = document.getElementById('confirm-second-factor-again');
		let confirmAgain: 'not-offered' | 'offered-and-reloads' | 'offered-without-reload' =
			'not-offered';
		if (action instanceof mounted.dom.window.HTMLButtonElement) {
			const reloadsBefore = reloads;
			action.click();
			await mounted.flush();
			confirmAgain = reloads > reloadsBefore ? 'offered-and-reloads' : 'offered-without-reload';
		}
		return { message, ...response, reloaded, confirmAgain };
	} finally {
		observer.disconnect();
		await mounted.close();
	}
}

it('offers organization creation only after native app confirmation and explains the page slug rule', async () => {
	const harness = await startLocalAuthHarness();
	try {
		await signInPeopleBrowser({ harness, email: ownerEmail });
		await expectOrganizationSetupFirst(harness);
		expect((await harness.totpAuthenticator.enrollApp(ownerEmail, harness.auth)).status).toBe(200);
		await expectOrganizationSetupFirst(harness);
		expect((await harness.totpAuthenticator.confirmApp(ownerEmail, harness.auth)).status).toBe(200);
		const html = await ownerPage(harness);
		const mounted = await mountIsolatedSignInDom({
			html,
			url: new URL('/owner-ready', harness.issuer).toString(),
		});
		try {
			expect(mounted.document.getElementById('create-organization')).not.toBeNull();
			const editHandle = [...mounted.document.querySelectorAll('#create-organization button')].find(
				(btn) => btn.textContent?.trim() === 'Edit handle',
			);
			if (editHandle instanceof mounted.dom.window.HTMLButtonElement) {
				editHandle.click();
				await mounted.flush();
			}
			const slug = mounted.document.querySelector('input[name="organizationSlug"]');
			const pattern = slug?.getAttribute('pattern') ?? '';
			expect(pattern).toBe('[a-z0-9\\-]+');
			// Browsers compile pattern with the v flag; an invalid one is silently ignored.
			expect(() => new RegExp(`^(?:${pattern})$`, 'v')).not.toThrow();
			const hint = mounted.document.getElementById(slug?.getAttribute('aria-describedby') ?? '');
			expect(hint?.textContent).toBe('Used in links: lowercase letters, numbers, hyphens.');
		} finally {
			await mounted.close();
		}
		expect(
			await submitOrganizationPage({ harness, html, slug: 'page-organization' }),
		).toMatchObject({ status: 200, reloaded: true, confirmAgain: 'not-offered' });
		expect(await harness.database.select({ slug: organization.slug }).from(organization)).toEqual([
			{ slug: 'page-organization' },
		]);
	} finally {
		await harness.close();
	}
});

it('explains a real expired step-up refusal from a previously offered form and changes no organization state', async () => {
	const harness = await startLocalAuthHarness();
	try {
		await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		const html = await ownerPage(harness);
		expect(
			(
				await harness.auth('/__auth-proof/set-clock', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ milliseconds: controlledSignInClock.now() + 15 * 60 * 1000 + 1 }),
				})
			).status,
		).toBe(200);
		const result = await submitOrganizationPage({ harness, html, slug: 'expired-step-up' });
		// One message that fits the done step, and the one action that returns to the confirm step.
		expect(result).toMatchObject({
			status: 403,
			code: 'SECOND_FACTOR_REQUIRED',
			reloaded: false,
			confirmAgain: 'offered-and-reloads',
		});
		expect(result.message).toBe(
			'Your confirmation has expired. Confirm with your app again to create the organization.',
		);
		expect(await harness.database.select({ id: organization.id }).from(organization)).toEqual([]);
		const mounted = await mountIsolatedSignInDom({
			html: await ownerPage(harness),
			url: new URL('/owner-ready', harness.issuer).toString(),
		});
		try {
			expect(mounted.document.getElementById('create-organization')).toBeNull();
			expect(mounted.document.body.textContent).toContain('Confirm your second factor first');
		} finally {
			await mounted.close();
		}
	} finally {
		await harness.close();
	}
});

it('keeps another native organization refusal distinct from the step-up message', async () => {
	const harness = await startLocalAuthHarness();
	try {
		await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		const html = await ownerPage(harness);
		expect((await submitOrganizationPage({ harness, html, slug: 'already-created' })).status).toBe(
			200,
		);
		const result = await submitOrganizationPage({ harness, html, slug: 'already-created' });
		expect(result).toMatchObject({
			status: 400,
			code: 'ORGANIZATION_ALREADY_EXISTS',
			reloaded: false,
			confirmAgain: 'not-offered',
		});
		expect(result.message).toBe('Organization creation was refused');
		expect(await harness.database.select({ slug: organization.slug }).from(organization)).toEqual([
			{ slug: 'already-created' },
		]);
	} finally {
		await harness.close();
	}
});
