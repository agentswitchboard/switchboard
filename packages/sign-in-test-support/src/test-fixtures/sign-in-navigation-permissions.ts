import { member } from '@agent-collaboration/sign-in-core';
import { and, eq } from 'drizzle-orm';
import type { Route } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import {
	installOrganizationBrowserCookie,
	OrganizationBrowserResponses,
} from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { waitForBrowserEvent } from '#sign-in-test-support/test-fixtures/playwright-network';
import {
	bootstrapNavigationAdmin,
	createNavigationMember,
	navigationMemberEmail,
	navigationOwnerEmail,
	peopleListPath,
	peopleLookupPath,
	readActiveOrganization,
	runNavigationSteps,
	visitNavigation,
	type NavigationBrowser,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';

const switchPath = '/api/auth/organization/set-active';

async function loseBeforeWrite(route: Route): Promise<void> {
	await route.abort('connectionclosed');
}

const orgSwitcherSelector = '[data-slot="dropdown-menu-trigger"][aria-label="Switch organization"]';

async function expectDestinations(
	browser: NavigationBrowser,
	names: readonly string[],
	options: {
		readonly showOrganizationAdmin?: boolean;
		readonly active?: { readonly name: string; readonly href: string };
	} = {},
): Promise<void> {
	const { page } = browser.proof;
	const active = options.active ?? { name: 'Security', href: '/me' };
	expect(await page.locator('[data-sb-frame="switchboard-shell"]').count()).toBe(1);
	const links = page.getByRole('navigation', { name: 'Signed-in navigation' }).getByRole('link');
	await links.first().waitFor();
	expect(await links.allTextContents()).toEqual(names);
	expect(
		await page.getByRole('link', { name: active.name, exact: true }).getAttribute('aria-current'),
	).toBe('page');
	expect(
		await page.getByRole('link', { name: active.name, exact: true }).getAttribute('href'),
	).toBe(active.href);

	await page.setViewportSize({ width: 400, height: 844 });
	await page.getByRole('button', { name: 'Open menu' }).click();
	const sheet = page.getByRole('dialog', { name: 'Sidebar' });
	await sheet.waitFor();
	expect(
		await sheet
			.getByRole('navigation', { name: 'Signed-in navigation' })
			.getByRole('link')
			.allTextContents(),
	).toEqual(names);
	// The drawer footer's "Security & Passkeys" link also matches "Security"; read the nav list.
	expect(
		await sheet
			.getByRole('navigation', { name: 'Signed-in navigation' })
			.getByRole('link', { name: active.name })
			.getAttribute('aria-current'),
	).toBe('page');
	expect(await sheet.getByRole('link', { name: 'Workspaces' }).count()).toBe(
		options.showOrganizationAdmin === true ? 1 : 0,
	);
	expect(await sheet.getByRole('link', { name: 'Machines' }).count()).toBe(
		names.includes('Machines') ? 1 : 0,
	);
	await page.keyboard.press('Escape');
	await sheet.waitFor({ state: 'hidden' });
	await page.setViewportSize({ width: 1280, height: 844 });
}

export async function observeNavigationPermissions(browser: NavigationBrowser): Promise<void> {
	const { harness, proof, organization } = browser;
	await bootstrapNavigationAdmin(browser);
	await visitNavigation(browser, '/me');
	await expectDestinations(browser, ['Approvals', 'Workspaces', 'Machines', 'People', 'Security'], {
		showOrganizationAdmin: true,
	});
	const switcher = proof.page.locator(orgSwitcherSelector);
	await switcher.click();
	await proof.page.getByRole('menuitemradio').first().waitFor();
	await proof.page.keyboard.press('Escape');

	const cookie = await createNavigationMember(browser);
	await installOrganizationBrowserCookie({ page: proof, issuer: harness.issuer, cookie });
	await visitNavigation(browser, '/me');
	expect(await readActiveOrganization(browser)).toBe(organization.id);
	await expectDestinations(browser, ['Approvals', 'Security']);
	await switcher.click();
	await proof.page.getByRole('menuitemradio').first().waitFor();
	expect(await proof.page.getByRole('link', { name: 'Workspaces' }).count()).toBe(0);
	await proof.page.keyboard.press('Escape');

	const before = await harness.database
		.select()
		.from(member)
		.where(eq(member.organizationId, organization.id));
	await runNavigationSteps(
		[
			'/people',
			'/machines',
			`/api/auth/organization/people?organizationId=${organization.id}`,
			`${peopleListPath}?organizationId=${organization.id}&offset=0`,
		],
		async (endpoint): Promise<void> => {
			const refused = await harness.auth(endpoint, { headers: { cookie } });
			expect(refused.status).toBe(403);
			expect(await refused.json()).toEqual({ kind: 'refused' });
		},
	);
	const lookup = await peoplePost(
		harness,
		'person-membership',
		{
			organizationId: organization.id,
			email: navigationOwnerEmail,
		},
		cookie,
	);
	expect(lookup.status).toBe(403);
	expect(await lookup.json()).toEqual({ kind: 'refused' });
	expect(
		await harness.database.select().from(member).where(eq(member.organizationId, organization.id)),
	).toEqual(before);
}

export async function observePeopleInShell(browser: NavigationBrowser): Promise<void> {
	const { proof, organization, harness, ownerCookie } = browser;
	await createNavigationMember(browser);
	await installOrganizationBrowserCookie({
		page: proof,
		issuer: harness.issuer,
		cookie: ownerCookie,
	});
	await visitNavigation(browser, '/me');
	const listResponse = await proof.responseTo(peopleListPath, async (): Promise<void> => {
		await proof.afterNavigation('/people', () =>
			proof.page.getByRole('link', { name: 'People', exact: true }).click(),
		);
		await proof.page.getByRole('table', { name: 'Members' }).waitFor();
		await proof.page.locator(`[data-sign-in-island-mounted] ${orgSwitcherSelector}`).waitFor();
		expect(await proof.page.getByRole('table', { name: 'Members' }).count()).toBe(1);
	});
	expect(listResponse.response.status).toBe(200);
	expect(new URL(proof.page.url()).pathname).toBe('/people');
	expect(
		await proof.page
			.getByRole('link', { name: 'People', exact: true })
			.getAttribute('aria-current'),
	).toBe('page');
	await proof.page
		.getByRole('table', { name: 'Members' })
		.getByRole('button', { name: `Look up ${navigationMemberEmail}` })
		.waitFor();
	expect(await proof.page.locator(orgSwitcherSelector).textContent()).toContain(organization.name);
	await proof.page.getByRole('textbox', { name: 'Email' }).fill(navigationMemberEmail);
	const lookedUp = await proof.responseTo(peopleLookupPath, async (): Promise<void> =>
		proof.page.getByRole('button', { name: 'Look up', exact: true }).click(),
	);
	expect(lookedUp.response.status).toBe(200);
	await proof.page
		.getByLabel('Membership result')
		.getByText(/member/iu)
		.waitFor();
}

export async function observeActiveOrganizationPermissions(
	browser: NavigationBrowser,
): Promise<void> {
	const { harness, proof, ownerCookie, ownerId, organization } = browser;
	const memberOrganizationName = 'Shell member organization';
	const created = await peoplePost(
		harness,
		'create',
		{
			name: memberOrganizationName,
			slug: 'shell-member-organization',
		},
		ownerCookie,
	);
	expect(created.status).toBe(200);
	const { id: memberOrganizationId } = z.object({ id: z.uuidv7() }).parse(await created.json());
	// Two simultaneous stored roles for the same actor distinguish active-role
	// authorization from a global owner shortcut. This arrangement is test-only.
	await harness.database
		.update(member)
		.set({ role: 'member' })
		.where(and(eq(member.organizationId, memberOrganizationId), eq(member.userId, ownerId)));
	expect(
		await harness.database
			.select({ id: member.organizationId, role: member.role })
			.from(member)
			.where(eq(member.userId, ownerId)),
	).toEqual(
		expect.arrayContaining([
			{ id: organization.id, role: 'owner' },
			{ id: memberOrganizationId, role: 'member' },
		]),
	);
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: organization.id }, ownerCookie))
			.status,
	).toBe(200);
	await visitNavigation(browser, '/people');
	await proof.page.getByRole('table', { name: 'Members' }).waitFor();
	await proof.afterNavigation('/approvals', () => chooseFromMenu(browser, memberOrganizationName));
	await proof.page
		.locator(orgSwitcherSelector)
		.filter({ hasText: memberOrganizationName })
		.waitFor();
	expect(await readActiveOrganization(browser)).toBe(memberOrganizationId);
	await expectDestinations(browser, ['Approvals', 'Security'], {
		active: { name: 'Approvals', href: '/approvals' },
	});
	await proof.page.locator(orgSwitcherSelector).click();
	await proof.page.getByRole('menuitemradio').first().waitFor();
	expect(await proof.page.getByRole('link', { name: 'Workspaces' }).count()).toBe(0);
	await proof.page.keyboard.press('Escape');

	// Back must request a fresh /people and refuse the preceding owner view.
	const restored = await proof.page.goBack();
	expect(new URL(proof.page.url()).pathname).toBe('/people');
	expect(restored?.status()).toBe(403);
	expect(await restored?.json()).toEqual({ kind: 'refused' });
	expect(await proof.page.getByRole('table', { name: 'Members' }).count()).toBe(0);
	const directPage = await harness.auth('/people', { headers: { cookie: ownerCookie } });
	expect(directPage.status).toBe(403);
	expect(await directPage.json()).toEqual({ kind: 'refused' });
	await runNavigationSteps(
		[memberOrganizationId, organization.id],
		async (organizationId): Promise<void> => {
			const list = await harness.auth(
				`${peopleListPath}?organizationId=${organizationId}&offset=0`,
				{
					headers: { cookie: ownerCookie },
				},
			);
			expect(list.status).toBe(403);
			expect(await list.json()).toEqual({ kind: 'refused' });
			const lookup = await peoplePost(
				harness,
				'person-membership',
				{
					organizationId,
					email: navigationOwnerEmail,
				},
				ownerCookie,
			);
			expect(lookup.status).toBe(403);
			expect(await lookup.json()).toEqual({ kind: 'refused' });
		},
	);
	expect(await readActiveOrganization(browser)).toBe(memberOrganizationId);
}

async function chooseFromMenu(browser: NavigationBrowser, name: string): Promise<void> {
	await browser.proof.page.locator(orgSwitcherSelector).click();
	await browser.proof.page.getByRole('menuitemradio', { name: new RegExp(name, 'u') }).click();
}

async function switchWithHeldReply(props: {
	readonly browser: NavigationBrowser;
	readonly replies: OrganizationBrowserResponses;
	readonly destination: '/approvals' | undefined;
	readonly choose: () => Promise<void>;
	readonly expectedStatus: 200 | 403;
	readonly expectedChoice: string | null;
	readonly loseReply: boolean;
}): Promise<void> {
	const { browser, replies } = props;
	const { proof } = browser;
	const order: string[] = [];
	const premature = Promise.withResolvers<never>();
	void premature.promise.catch(() => undefined);
	let settlementStarted = false;
	const destination = waitForBrowserEvent<string>({
		signal: proof.signal,
		subscribe: (receive) => {
			function observe(event: {
				readonly type?: string;
				readonly request: { readonly url: string };
			}): void {
				const url = new URL(event.request.url);
				if (
					event.type !== 'Document' ||
					url.origin !== browser.harness.issuer ||
					url.pathname !== '/approvals'
				)
					return;
				order.push('destination-request');
				if (!settlementStarted)
					premature.reject(new Error('Destination requested before set-active reply settlement'));
				receive(url.pathname);
			}
			proof.protocol.on('Network.requestWillBeSent', observe);
			return (): void => {
				proof.protocol.off('Network.requestWillBeSent', observe);
			};
		},
		matches: () => true,
	});
	try {
		await proof.afterNavigation(props.destination, async (): Promise<void> => {
			const pending = replies.arm((url) => url.pathname === switchPath);
			await props.choose();
			const held = await Promise.race([pending, premature.promise]);
			order.push('reply-held');
			expect(held.responseStatusCode).toBe(props.expectedStatus);
			expect(await readActiveOrganization(browser)).toBe(props.expectedChoice);
			expect(order).toEqual(['reply-held']);
			const settlement = props.loseReply ? 'reply-drop' : 'reply-delivery';
			// This is the CDP release/loss command boundary. Headers can reach
			// Fetch before the whole reply body finishes, including on navigation.
			settlementStarted = true;
			order.push(settlement);
			if (props.loseReply) await replies.lose(held);
			else await replies.releaseForNavigation(held);
			await destination.completed;
			expect(order).toEqual(['reply-held', settlement, 'destination-request']);
			process.stdout.write(
				`${JSON.stringify({ event: 'navigation-switch-order', status: props.expectedStatus, order })}\n`,
			);
		});
	} finally {
		destination.cancel();
	}
}

export async function observeNavigationSwitch(browser: NavigationBrowser): Promise<void> {
	const { harness, proof, ownerCookie, organization, ownerId } = browser;
	const secondName = 'Second shell membership';
	const created = await peoplePost(
		harness,
		'create',
		{ name: secondName, slug: 'second-shell-membership' },
		ownerCookie,
	);
	expect(created.status).toBe(200);
	const { id: secondId } = z.object({ id: z.uuidv7() }).parse(await created.json());
	const secondMembership = (
		await harness.database
			.select()
			.from(member)
			.where(and(eq(member.organizationId, secondId), eq(member.userId, ownerId)))
	)[0];
	if (secondMembership === undefined) throw new Error('Second owner membership missing');
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: organization.id }, ownerCookie))
			.status,
	).toBe(200);

	const replies = new OrganizationBrowserResponses(proof);
	await replies.enable(harness.issuer);
	await withNativeBrowserCleanup(
		async (): Promise<void> => {
			await visitNavigation(browser, '/people');
			await runNavigationSteps([false, true], async (loseReply): Promise<void> => {
				await switchWithHeldReply({
					browser,
					replies,
					destination: '/approvals',
					choose: () => chooseFromMenu(browser, secondName),
					expectedStatus: 200,
					expectedChoice: secondId,
					loseReply,
				});
				await proof.page.locator(orgSwitcherSelector).filter({ hasText: secondName }).waitFor();
				expect(await readActiveOrganization(browser)).toBe(secondId);
				if (!loseReply) {
					await proof.page.goBack();
					await proof.page.locator(orgSwitcherSelector).filter({ hasText: secondName }).waitFor();
					expect(new URL(proof.page.url()).pathname).toBe('/people');
				}
				expect(
					(
						await peoplePost(
							harness,
							'set-active',
							{ organizationId: organization.id },
							ownerCookie,
						)
					).status,
				).toBe(200);
				await visitNavigation(browser, '/me');
			});

			// Playwright disables BFCache by default. Observe the real Back above,
			// then drive the already-mounted page's persisted-restoration handler.
			await visitNavigation(browser, '/people');
			const oldOrganization = proof.page
				.locator(orgSwitcherSelector)
				.filter({ hasText: organization.name });
			expect(await oldOrganization.isVisible()).toBe(true);
			expect(
				(await peoplePost(harness, 'set-active', { organizationId: secondId }, ownerCookie)).status,
			).toBe(200);
			expect(await readActiveOrganization(browser)).toBe(secondId);
			expect(await oldOrganization.isVisible()).toBe(true);
			process.stdout.write(
				'Navigation N3: dispatching persisted pageshow to the mounted stale document\n',
			);
			const restored = await proof.responseTo('/people', () =>
				proof.afterNavigation('/people', () =>
					proof.page.evaluate((): void => {
						window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
					}),
				),
			);
			expect(restored.response.status).toBe(200);
			await proof.page.locator(orgSwitcherSelector).filter({ hasText: secondName }).waitFor();
			expect(await readActiveOrganization(browser)).toBe(secondId);
			expect(await oldOrganization.count()).toBe(0);
			expect(
				(await peoplePost(harness, 'set-active', { organizationId: organization.id }, ownerCookie))
					.status,
			).toBe(200);
			await visitNavigation(browser, '/me');

			// Lose the request at its ingress. No commit is possible, and the readback
			// must land on the still-active organization.
			await replies.close();
			await proof.page.route(`**${switchPath}`, loseBeforeWrite);
			try {
				await proof.afterNavigation('/approvals', () => chooseFromMenu(browser, secondName));
				await proof.page
					.locator(orgSwitcherSelector)
					.filter({ hasText: organization.name })
					.waitFor();
				expect(await readActiveOrganization(browser)).toBe(organization.id);
			} finally {
				await proof.page.unroute(`**${switchPath}`, loseBeforeWrite);
			}
			await replies.enable(harness.issuer);

			await runNavigationSteps([false, true], async (loseReply): Promise<void> => {
				await visitNavigation(browser, '/me');
				await proof.page.locator(orgSwitcherSelector).click();
				await harness.database.delete(member).where(eq(member.id, secondMembership.id));
				await switchWithHeldReply({
					browser,
					replies,
					destination: undefined,
					choose: () =>
						proof.page.getByRole('menuitemradio', { name: /Second shell membership/u }).click(),
					expectedStatus: 403,
					expectedChoice: null,
					loseReply,
				});
				expect(new URL(proof.page.url()).pathname).toBe('/owner-ready');
				const choice = proof.page.getByRole('button', { name: `Choose ${organization.name}` });
				await choice.waitFor();
				expect(await choice.isEnabled()).toBe(true);
				expect(await proof.page.locator('#choose-organization button').count()).toBe(1);
				await proof.afterNavigation('/owner-ready', () => choice.click());
				await proof.page.getByRole('link', { name: 'Security' }).click();
				await proof.page
					.locator(orgSwitcherSelector)
					.filter({ hasText: organization.name })
					.waitFor();
				expect(await readActiveOrganization(browser)).toBe(organization.id);
				await harness.database.insert(member).values(secondMembership);
			});
			await visitNavigation(browser, '/me');
			await proof.page.locator(orgSwitcherSelector).click();
			await harness.database.delete(member).where(eq(member.userId, ownerId));
			await switchWithHeldReply({
				browser,
				replies,
				destination: undefined,
				choose: () =>
					proof.page.getByRole('menuitemradio', { name: /Second shell membership/u }).click(),
				expectedStatus: 403,
				expectedChoice: null,
				loseReply: false,
			});
			await proof.page.getByRole('button', { name: 'Create organization' }).waitFor();
			expect(await proof.page.locator('#choose-organization').count()).toBe(0);
			expect(await readActiveOrganization(browser)).toBeNull();
		},
		() => replies.close(),
	);
}
