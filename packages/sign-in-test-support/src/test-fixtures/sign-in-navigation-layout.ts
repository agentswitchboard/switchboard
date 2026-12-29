import { passkey } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import type { Route } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import { holdCommittedDocumentReply } from '#sign-in-test-support/test-fixtures/committed-document-reply-hold';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import type { MePageWaitBlock } from '#sign-in-test-support/test-fixtures/me-page-request-tracker';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import {
	bootstrapNavigationAdmin,
	navigationOwnerEmail,
	runNavigationSteps,
	visitNavigation,
	type NavigationBrowser,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import { awaitMePageRequestsAfter } from '#sign-in-test-support/test-fixtures/sign-in-navigation-setup';

import { signedInRouteContextPath } from '../../../sign-in-core/src/contracts/sign-in-route-bundles';

export interface HeldBrowserReply {
	readonly status: Promise<number>;
	/** How many requests the route has seen, including those it passed through after the first. */
	readonly matchedRequests: () => number;
	readonly release: () => void;
	readonly close: () => Promise<void>;
}

/**
 * Holds the first request matching `pattern` and passes every later one through.
 *
 * The route is never registered with `{ times: 1 }`. Playwright drops a spent route at
 * once, and when it was the last one it sends `Fetch.disable` while the held document's
 * own subresources are being requested. A request that Chromium creates during that
 * disable is neither paused nor served, the document never reaches DOMContentLoaded, and
 * the zero-timeout `goto` waits forever. `close()` removes the route once the page has
 * settled.
 */
export async function holdBrowserReply(
	browser: NavigationBrowser,
	pattern: RegExp,
	signal: AbortSignal = browser.signal,
): Promise<HeldBrowserReply> {
	const requested = Promise.withResolvers<number>();
	const release = Promise.withResolvers<void>();
	const ended = Promise.withResolvers<void>();
	void requested.promise.catch(() => undefined);
	void ended.promise.catch(() => undefined);
	let entered = false;
	let matchedRequests = 0;
	function abort(): void {
		requested.reject(signal.reason);
		release.resolve();
	}
	if (signal.aborted) abort();
	else signal.addEventListener('abort', abort, { once: true });
	async function hold(route: Route): Promise<void> {
		matchedRequests += 1;
		if (entered) {
			await route.fallback();
			return;
		}
		entered = true;
		try {
			const response = await route.fetch();
			requested.resolve(response.status());
			await release.promise;
			await route.fulfill({ response });
			ended.resolve();
		} catch (error) {
			requested.reject(error);
			ended.reject(error);
		}
	}
	await browser.proof.page.route(pattern, hold);
	return {
		status: requested.promise,
		matchedRequests: () => matchedRequests,
		release: () => release.resolve(),
		async close(): Promise<void> {
			signal.removeEventListener('abort', abort);
			release.resolve();
			if (!browser.proof.page.isClosed()) {
				await browser.proof.page.unroute(pattern, hold);
				if (entered) await ended.promise;
			}
		},
	};
}

const passkeyList = /\/api\/auth\/passkey\/list-user-passkeys(?:\?|$)/u;

const paintedControl = z.object({
	x: z.number(),
	y: z.number(),
	width: z.number(),
	height: z.number(),
});
const layoutFrame = z.object({
	phase: z.enum(['mount', 'list']),
	add: paintedControl.nullable(),
	following: paintedControl.nullable(),
	hit: z.boolean(),
});
async function installLayoutFrameProbe(
	proof: NavigationBrowser['proof'],
	operation: string,
): Promise<void> {
	await proof.evaluate(
		`(()=>{
		const frames=[];
		let phase='mount';
		let running=true;
		function control(label){
			const visible=[...document.querySelectorAll('button')].filter(button=>
				button.textContent.trim()===label && button.getClientRects().length>0);
			return visible.length===1 ? visible[0] : null;
		}
		function box(button) {
			if(!button)return null;
			const {x,y,width,height}=button.getBoundingClientRect();
			return {x,y,width,height};
		}
		function sample(){
			if(!running)return;
			const add=control('Add passkey');
			const target=box(add);
			const hit=target!==null && add.contains(document.elementFromPoint(
				target.x+target.width/2, target.y+target.height/2));
			frames.push({phase,add:target,following:box(control('Regenerate codes')),hit});
			requestAnimationFrame(sample);
		}
		window.navigationLayoutFrames={
			next(nextPhase){phase=nextPhase;return new Promise(resolve=>requestAnimationFrame(()=>resolve(true)));},
			finish(){return new Promise(resolve=>requestAnimationFrame(()=>{running=false;resolve(frames);}));}
		};
		requestAnimationFrame(sample);
		return true;
	})()`,
		z.literal(true),
		undefined,
		operation,
	);
}

export async function observePasskeyLayout(browser: NavigationBrowser): Promise<void> {
	const { proof, harness } = browser;
	proof.recordAwait('N8 add virtual authenticator');
	await proof.addVirtualAuthenticator();
	const add = proof.page.getByRole('button', { name: 'Add passkey', exact: true });
	const following = proof.page.getByRole('button', { name: 'Regenerate codes', exact: true });
	async function positions(): Promise<readonly object[]> {
		expect(await add.count()).toBe(1);
		const addBox = await add.boundingBox();
		const followingBox = await following.boundingBox();
		if (addBox === null || followingBox === null) throw new Error('Persistent control missing');
		return [addBox, followingBox];
	}

	await runNavigationSteps([0, 1, 4], async (count): Promise<void> => {
		await runNavigationSteps([400, 1280], async (width): Promise<void> => {
			// Named in the failure evidence, so a wait that never ends says which one it is.
			const phase = (name: string): string => `N8 count=${count} width=${width}: ${name}`;
			proof.recordAwait(phase('resize viewport'));
			await proof.page.setViewportSize({ width, height: 844 });
			proof.recordAwait(phase('hold list reply'));
			const list = await holdCommittedDocumentReply(proof, {
				urlPattern: '*/api/auth/passkey/list-user-passkeys*',
				matches: passkeyList,
				signal: browser.signal,
			});
			await withNativeBrowserCleanup(
				// The visit ends on the Me island's own requests, so no request is still open on close.
				() =>
					awaitMePageRequestsAfter(browser, async (): Promise<void> => {
						proof.recordAwait(phase('goto /me'));
						const navigation = await proof.page.goto(`${harness.issuer}/me`, {
							waitUntil: 'commit',
						});
						expect(navigation?.status()).toBe(200);
						proof.recordAwait(phase('held list.status'));
						expect(await list.status).toBe(200);
						proof.recordAwait(phase('mount persistent controls and skeleton'));
						await add.waitFor();
						await following.waitFor();
						await proof.page
							.getByRole('region', { name: 'Passkey list' })
							.locator('[data-slot="skeleton"]')
							.first()
							.waitFor();
						proof.recordAwait(phase('measure mounted positions'));
						expect(await add.isEnabled()).toBe(true);
						const mountedPositions = await positions();
						await installLayoutFrameProbe(proof, phase('install layout frame probe'));
						await proof.evaluate(
							"window.navigationLayoutFrames.next('list')",
							z.literal(true),
							undefined,
							phase('layout probe next(list)'),
						);
						list.release();
						const rows = proof.page
							.getByRole('region', { name: 'Passkey list' })
							.getByRole('listitem');
						proof.recordAwait(phase('wait for passkey list rows'));
						if (count === 0)
							await proof.page.getByText('No passkeys yet.', { exact: true }).waitFor();
						else await rows.nth(count - 1).waitFor({ state: 'attached' });
						expect(await rows.count()).toBe(count);
						const frames = await proof.evaluate(
							'window.navigationLayoutFrames.finish()',
							z.array(layoutFrame),
							undefined,
							phase('layout probe finish'),
						);
						expect(frames.length).toBeGreaterThan(0);
						expect(
							frames.every((frame) => frame.hit && frame.add !== null && frame.following !== null),
						).toBe(true);
						expect(mountedPositions).toHaveLength(2);
						process.stdout.write(
							`${JSON.stringify({ event: 'navigation-layout-frames', width, count, frames: frames.length })}\n`,
						);
						if (count > 1) {
							proof.recordAwait(phase('focus and scroll check'));
							const viewport = proof.page.getByRole('region', { name: 'Passkey list' });
							await rows.last().getByRole('button', { name: 'Rename' }).focus();
							expect(
								await rows
									.last()
									.getByRole('button', { name: 'Rename' })
									.evaluate((button) => button === document.activeElement),
							).toBe(true);
							expect(
								await viewport.evaluate((region) => region.scrollHeight >= region.clientHeight),
							).toBe(true);
						}
						proof.recordAwait(phase('Me page requests at rest'));
					}).then(() => undefined),
				(): Promise<void> => {
					proof.recordAwait(phase('close list hold'));
					return list.close();
				},
			);
		});
		if (count === 0) {
			const registration = await proof.responseTo('/api/auth/passkey/verify-registration', () =>
				add.click(),
			);
			expect(registration.response.status).toBe(200);
			proof.recordAwait('N8 count=0: registered passkey row');
			await proof.page
				.getByRole('region', { name: 'Passkey list' })
				.getByRole('listitem')
				.first()
				.waitFor({ state: 'attached' });
		}
		if (count === 1) {
			// Arrange a populated store without reusing the native authenticator
			// for another credential that the provider has already excluded.
			proof.recordAwait('N8 count=1: store more passkeys');
			const registered = (
				await harness.database.select().from(passkey).where(eq(passkey.userId, browser.ownerId))
			)[0];
			if (registered === undefined) throw new Error('Native layout fixture passkey missing');
			await harness.database.insert(passkey).values(
				Array.from({ length: 3 }, (_, index) => {
					const id = controlledSignInIds.nextId();
					return {
						...registered,
						id,
						credentialID: Buffer.from(id).toString('base64url'),
						name: `Additional layout passkey ${index + 1}`,
					};
				}),
			);
		}
	});
	proof.recordAwait('N8 cancelled hold proof');
	await observeCancelledHoldProof(browser);
}

/** Navigates to a Me document whose hold is cancelled before its request arrives. */
export async function observeCancelledHoldProof(
	browser: NavigationBrowser,
	options: { readonly onBlocked?: (block: MePageWaitBlock) => void } = {},
): Promise<void> {
	const { proof, harness } = browser;
	const cancelled = new AbortController();
	const absent = await holdBrowserReply(
		browser,
		/\/me\?hold-cancel-proof=1$/u,
		AbortSignal.any([browser.signal, cancelled.signal]),
	);
	try {
		cancelled.abort(new Error('Held request cancelled before arrival'));
		absent.release();
		// The navigation ends on the Me island's own requests, not at DOMContentLoaded, so none is
		// still open in the proof server when the harness closes.
		await awaitMePageRequestsAfter(
			browser,
			async (): Promise<void> => {
				await proof.navigate(`${harness.issuer}/me?hold-cancel-proof=1`);
				await expect(absent.status).rejects.toThrow('Held request cancelled before arrival');
			},
			options,
		);
	} finally {
		await absent.close();
	}
}

export async function observeNavigationComposition(browser: NavigationBrowser): Promise<void> {
	const { proof, harness, ownerId } = browser;
	await visitNavigation(browser, '/me');
	await proof.page.locator('[data-sb-view="security"]').waitFor();
	expect(await proof.page.locator('[data-sb-frame="switchboard-shell"]').count()).toBe(1);
	expect(await proof.page.locator('[data-sb-view="security"]').count()).toBe(1);
	expect(await proof.page.getByRole('button', { name: 'Add passkey' }).count()).toBe(1);
	const empty = proof.page.getByText('No passkeys yet.', { exact: true });
	await empty.waitFor();
	expect(await empty.getAttribute('data-slot')).toBe('empty-description');
	await proof.addVirtualAuthenticator();
	const registration = await proof.responseTo('/api/auth/passkey/verify-registration', () =>
		proof.page.getByRole('button', { name: 'Add passkey' }).click(),
	);
	expect(registration.response.status).toBe(200);
	const row = proof.page.getByRole('region', { name: 'Passkey list' }).getByRole('listitem');
	await row.waitFor();
	expect(await row.getAttribute('data-slot')).toBe('item');
	const [registered] = await harness.database
		.select({ id: passkey.id, name: passkey.name })
		.from(passkey)
		.where(eq(passkey.userId, ownerId));
	if (registered === undefined) throw new Error('Composition fixture passkey missing');
	await row.getByRole('button', { name: 'Rename' }).click();
	const field = row.locator('[data-slot="field"]');
	const name = row.getByRole('textbox', { name: 'Passkey name' });
	await name.waitFor();
	expect(await field.getByRole('textbox', { name: 'Passkey name' }).count()).toBe(1);
	await name.fill('A name that the store refuses');
	await harness.setDatabaseFault({
		operation: 'update',
		table: 'passkey',
		key: registered.id,
		once: true,
	});
	const refused = await proof.responseTo('/api/auth/passkey/update-passkey', () =>
		row.getByRole('button', { name: 'Save' }).click(),
	);
	expect(refused.response.status).toBeGreaterThanOrEqual(400);
	const error = row.getByRole('alert');
	await error.waitFor();
	expect(await error.getAttribute('data-slot')).toBe('field-error');
	expect(await name.getAttribute('aria-describedby')).toBe(await error.getAttribute('id'));
	expect(
		(
			await harness.database
				.select({ name: passkey.name })
				.from(passkey)
				.where(eq(passkey.id, registered.id))
		)[0]?.name,
	).toBe(registered.name);
	await row.getByRole('button', { name: 'Cancel' }).click();
	await proof.page.setViewportSize({ width: 400, height: 844 });
	await proof.page.getByRole('button', { name: 'Open menu' }).click();
	const sheet = proof.page.getByRole('dialog', { name: 'Sidebar' });
	await sheet.waitFor();
	expect(await sheet.getByRole('navigation', { name: 'Signed-in navigation' }).count()).toBe(1);
}

/**
 * Security mints the document's web person-link token with a same-origin POST, and the navigation
 * to Workspaces keeps that link. The stand-in central refuses change records (the
 * organization-admin B2e journey proves creates against real central), so the island says so.
 */
export async function observeOrganizationAdminFromMenu(browser: NavigationBrowser): Promise<void> {
	const { proof, harness, organization } = browser;
	await bootstrapNavigationAdmin(browser);
	const mint = proof.page.waitForRequest((request) =>
		/\/api\/fleet\/organizations\/[^/]+\/ws\/web-token$/u.test(new URL(request.url()).pathname),
	);
	await visitNavigation(browser, '/me');
	const adminPage = await proof.responseTo(signedInRouteContextPath, () =>
		proof.afterNavigation('/organization-admin', () =>
			proof.page.getByRole('link', { name: 'Workspaces', exact: true }).click(),
		),
	);
	expect(adminPage.response.status).toBe(200);
	expect(new URL(adminPage.response.url).searchParams.get('route')).toBe('/organization-admin');
	expect(new URL(proof.page.url()).pathname).toBe('/organization-admin');
	await proof.page.locator('[data-sb-view="boards-inbox"]').waitFor();
	await proof.page.getByRole('heading', { name: 'Workspaces', exact: true }).waitFor();
	// The rail keeps the signed-in owner on Workspaces too: its avatar shows the initial of the name
	// derived from the owner's email (never the 'Account' fallback's `A`), and the account menu it
	// opens shows that name and the email.
	const [ownerAccountName = ''] = navigationOwnerEmail.split('@');
	const accountMenu = proof.page.locator(
		'[data-sb-frame="switchboard-shell"] [data-slot="dropdown-menu-trigger"][aria-label="Account menu"]',
	);
	const accountBadge = (await accountMenu.textContent()) ?? '';
	expect(accountBadge.trim()).toBe(ownerAccountName.slice(0, 1).toUpperCase());
	expect(accountBadge).not.toContain('Account');
	await accountMenu.click();
	const accountMenuContent = proof.page.getByRole('menu');
	await accountMenuContent.getByText(ownerAccountName, { exact: true }).waitFor();
	await accountMenuContent.getByText(navigationOwnerEmail, { exact: true }).waitFor();
	expect((await accountMenuContent.textContent()) ?? '').not.toContain('Account');
	await proof.page.keyboard.press('Escape');
	await accountMenuContent.waitFor({ state: 'hidden' });
	const minted = await mint;
	const mintAddress = new URL(minted.url());
	expect([minted.method(), mintAddress.origin, mintAddress.pathname, mintAddress.search]).toEqual([
		'POST',
		new URL(harness.issuer).origin,
		`/api/fleet/organizations/${organization.id}/ws/web-token`,
		'',
	]);
	await proof.page.getByRole('tab', { name: 'Manage', exact: true }).click();
	await proof.page.locator('[data-sb-view="workspaces"]').waitFor();
	await proof.page
		.locator('#status')
		.getByText('Switchboard could not load this information.')
		.waitFor();
	expect(browser.central.passages).toHaveLength(1);
}
