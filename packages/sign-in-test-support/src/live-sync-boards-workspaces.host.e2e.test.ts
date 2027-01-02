import { personLinkCalls } from '@agent-collaboration/sign-in-core';
import {
	composeDraftStorageKey,
	createComposeDraft,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type { Browser, Locator, Page } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { launchPagePerformanceBrowser } from '#sign-in-test-support/test-fixtures/page-performance-observation';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	bootstrapNavigationAdmin,
	createNavigationMember,
	withNavigationHost,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

useControlledSignInClock();
const host = z
	.enum(['cloudflare', 'node'])
	.default('cloudflare')
	.parse(process.env['SIGN_IN_TEST_HOST']);
const desktop = { width: 1440, height: 900 };
const allTopics = ['approvals', 'machines', 'boards', 'inbox', 'workspaces'] as const;
const centralChangedSchema = z.strictObject({
	kind: z.literal('centralChanged'),
	topics: z.array(z.enum(allTopics)),
});

async function checkPhone(page: Page): Promise<void> {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator('[data-sb-phone-tab-bar]').waitFor();
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(
		0,
	);
	await page.setViewportSize(desktop);
}

async function topicBarrier(
	targets: readonly (readonly [Page, readonly unknown[]])[],
	notify: () => void,
): Promise<void> {
	const before = targets.map(([, frames]) => frames.length);
	notify();
	await Promise.all(
		targets.map(async ([page, frames], index) => {
			await expect.poll(() => frames.length, { timeout: 10_000 }).toBe((before[index] ?? 0) + 1);
			await page.evaluate(() => Promise.resolve());
		}),
	);
}

async function scrollDown(page: Page, selector: string): Promise<number> {
	await expect
		.poll(
			() =>
				page.evaluate((sel) => {
					const el = document.querySelector(sel);
					if (el instanceof HTMLElement && el.scrollHeight > el.clientHeight) return 'ok';
					const found = el instanceof HTMLElement;
					const composePlacement =
						document
							.querySelector('[data-sb-compose-state]')
							?.getAttribute('data-sb-compose-placement') ?? null;
					return JSON.stringify({
						found,
						scrollHeight: found ? el.scrollHeight : 0,
						clientHeight: found ? el.clientHeight : 0,
						overflowY: found ? getComputedStyle(el).overflowY : null,
						composePlacement,
					});
				}, selector),
			{ timeout: 10_000 },
		)
		.toBe('ok');
	const top = await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!(el instanceof HTMLElement)) return 0;
		el.scrollTop = 120;
		return el.scrollTop;
	}, selector);
	expect(top).toBeGreaterThan(0);
	return top;
}

function readScrollTop(page: Page, selector: string): Promise<number> {
	return page.evaluate((sel) => {
		const el = document.querySelector(sel);
		return el instanceof HTMLElement ? el.scrollTop : -1;
	}, selector);
}
async function trackActive(page: Page, key: string, selector: string): Promise<void> {
	await page.evaluate(([k, sel]) => Object.assign(window, { [k]: document.querySelector(sel) }), [
		key,
		selector,
	] as const);
}
async function expectSameActive(page: Page, key: string, selector: string): Promise<void> {
	expect(
		await page.evaluate(
			([k, sel]) => {
				const el = document.querySelector(sel);
				return el === Reflect.get(window, k) && document.activeElement === el;
			},
			[key, selector] as const,
		),
	).toBe(true);
}
const countCalls = (calls: readonly { readonly call: string }[], ...names: string[]): number =>
	calls.filter((item) => names.includes(item.call)).length;
async function openAuthPage(
	browser: Browser,
	issuer: string,
	cookie: string,
): Promise<{ readonly page: Page; readonly frames: unknown[]; readonly docLoads: () => number }> {
	const context = await browser.newContext({ viewport: desktop, serviceWorkers: 'block' });
	await installOrganizationBrowserCookie({ page: { context }, issuer, cookie });
	const page = await context.newPage();
	page.setDefaultTimeout(10000);
	let loads = 0;
	page.on('load', () => {
		loads += 1;
	});
	const frames: unknown[] = [];
	page.on('websocket', (socket) =>
		socket.on('framereceived', ({ payload }) => {
			if (typeof payload !== 'string' || payload === 'pong') return;
			const value: unknown = JSON.parse(payload);
			if (
				z.object({ kind: z.enum(['changesSubscribed', 'centralChanged']) }).safeParse(value).success
			)
				frames.push(value);
		}),
	);
	return { page, frames, docLoads: () => loads };
}
const nextId = (): string => controlledSignInIds.nextId();
const handled = (
	body: Record<string, unknown>,
): { readonly kind: 'handled'; readonly body: Record<string, unknown> } => ({
	kind: 'handled',
	body,
});
const makeThread = (
	workspaceId: string,
	threadId: string,
	title: string,
	at: number,
	preview: string,
	postCount = 1,
): Record<string, unknown> => ({
	workspaceId,
	threadId,
	title,
	state: 'active',
	postCount,
	lastActivityAtMs: at,
	lastPostAtMs: at,
	lastPostPreview: preview,
	seatedActors: [],
});
const makeWs = (workspaceId: string, name: string): Record<string, unknown> => ({
	workspace: { workspaceId, name, description: '', state: 'active' },
	callerMembership: 'activeManager',
});
const ts = '2026-12-01T00:00:00Z';
const makeMember = (
	ws: string,
	id: string,
	personId: string,
	by: string,
	role: string,
): Record<string, unknown> => ({
	membershipId: id,
	workspaceId: ws,
	personId,
	role,
	state: 'active',
	addedVia: 'invite',
	addedByPersonId: by,
	createdAt: ts,
	updatedAt: ts,
});
const makeJoinReq = (
	ws: string,
	id: string,
	requesterPersonId: string,
	note: string,
): Record<string, unknown> => ({
	joinRequestId: id,
	workspaceId: ws,
	requesterPersonId,
	requestedRole: 'workspaceOperator',
	note,
	state: 'pending',
	resolutionReason: null,
	decidedByPersonId: null,
	decidedAt: null,
	expiresAt: '2099-01-01T00:00:00Z',
	createdAt: ts,
	updatedAt: ts,
});
const makeRecord = (
	id: string,
	targetId: string,
	createdAtMillis: number,
): Record<string, unknown> => ({
	kind: 'workspaceCreated',
	id,
	requestId: nextId(),
	origin: { kind: 'automatic' },
	targetId,
	createdAtMillis,
});

async function runLiveCentralBrowser(
	onCall: NonNullable<Parameters<typeof startStandInCentralApprovals>[0]['onCall']>,
	run: (args: {
		readonly browser: Browser;
		readonly central: Awaited<ReturnType<typeof startStandInCentralApprovals>>;
		readonly owner: Parameters<Parameters<typeof withNavigationHost>[0]['exercise']>[0];
		readonly signal: AbortSignal;
	}) => Promise<void>,
): Promise<void> {
	await runProofBrowserScenario(async (signal) => {
		const central = await startStandInCentralApprovals({
			views: [],
			endedAt: '2030-01-01T00:00:00Z',
			onCall,
		});
		try {
			await withNavigationHost({
				host,
				centralWebSocketOrigin: central.webSocketOrigin,
				exercise: async (owner) => {
					await bootstrapNavigationAdmin(owner);
					await owner.harness.settleDeferredWork();
					owner.harness.centralProvisioning.replyWith('provisioned');
					const browser = await launchPagePerformanceBrowser(30000);
					try {
						await run({ browser, central, owner, signal });
						expect(central.violations).toEqual([]);
						signal.throwIfAborted();
					} finally {
						await browser.close();
					}
				},
			});
		} finally {
			await central.close();
		}
	});
}

it('updates Boards & Inbox live on boards/inbox notices while preserving deeper pages, composer DOM/focus/scroll, and member topic gating', async () => {
	const ids = {
		ws: nextId(),
		t1: nextId(),
		t2: nextId(),
		t3: nextId(),
		p1: nextId(),
		p2: nextId(),
		m1: nextId(),
		m2: nextId(),
		author: nextId(),
	};
	const entry = (
		postId: string,
		body: string,
		createdAtMs: number,
		extra: Record<string, unknown>,
	): Record<string, unknown> => ({
		workspaceId: ids.ws,
		threadId: ids.t1,
		postId,
		authorActorId: ids.author,
		authorIdentity: { kind: 'person', personId: ids.author },
		body,
		createdAtMs,
		...extra,
	});
	const longBody = Array.from({ length: 60 }, (_, idx) => `Initial checklist item ${idx + 1}`).join(
		'\n\n',
	);
	let liveBoard = false;
	let liveInbox = false;

	await runLiveCentralBrowser(
		({ call, body }) => {
			if (call === 'listOrganizationWorkspaces')
				return handled({ workspaces: [makeWs(ids.ws, 'Design')], next: null });
			if (call === 'listWorkspaceThreads') {
				const parsed = personLinkCalls.listWorkspaceThreads.body.parse(body);
				if (parsed.after !== null && parsed.after !== undefined)
					return handled({
						threads: [makeThread(ids.ws, ids.t2, 'Deeper roadmap thread', 100, 'Older roadmap')],
						next: null,
					});
				return handled({
					threads: [
						...(liveBoard
							? [makeThread(ids.ws, ids.t3, 'Live incident thread', 300, 'Fresh live thread')]
							: []),
						makeThread(
							ids.ws,
							ids.t1,
							'Launch checklist',
							200,
							liveBoard ? 'Live follow-up post' : 'Initial post',
							liveBoard ? 2 : 1,
						),
					],
					next: { lastActivityAtMs: 200, threadId: ids.t1 },
				});
			}
			if (call === 'listThreadPosts')
				return handled({
					posts: [
						entry(ids.p1, longBody, 200, { addressees: [] }),
						...(liveBoard
							? [entry(ids.p2, 'Live follow-up post body', 250, { addressees: [] })]
							: []),
					],
					actors: [],
					nextCursor: null,
				});
			if (call === 'fetchPersonInbox')
				return handled({
					items: [
						...(liveInbox
							? [entry(ids.m2, 'Urgent live mention for you', 350, { read: false })]
							: []),
						entry(ids.m1, 'Existing mention', 150, { read: true }),
					],
					next: null,
				});
			if (call === 'listOrganizationMachines') return handled({ machines: [], next: null });
			return { kind: 'fallthrough' };
		},
		async ({ browser, central, owner }) => {
			const memberCookie = await createNavigationMember(owner);
			await owner.harness.settleDeferredWork();
			const issuer = owner.harness.issuer;
			const [win, member] = await Promise.all([
				openAuthPage(browser, issuer, owner.ownerCookie),
				openAuthPage(browser, issuer, memberCookie),
			]);
			const windowA = win.page;
			await windowA.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
				key: composeDraftStorageKey(owner.ownerId, owner.organization.id),
				value: JSON.stringify(
					createComposeDraft({
						kind: 'boardThread',
						workspaceId: ids.ws,
						workspaceLabel: 'Design',
						threadId: ids.t1,
						threadLabel: 'Launch checklist',
					}),
				),
			});
			await Promise.all([
				windowA.goto(issuer + '/organization-admin'),
				member.page.goto(issuer + '/approvals'),
			]);
			await expect
				.poll(() => win.frames[0], { timeout: 10_000 })
				.toEqual({ kind: 'changesSubscribed', topics: [...allTopics] });
			await expect
				.poll(() => member.frames[0], { timeout: 10_000 })
				.toEqual({ kind: 'changesSubscribed', topics: ['approvals'] });
			await windowA.locator(`[data-board-thread="${ids.t1}"]`).waitFor();
			await windowA.getByRole('button', { name: 'Load more threads', exact: true }).click();
			await windowA.locator(`[data-board-thread="${ids.t2}"]`).waitFor();
			await windowA.locator(`[data-board-thread="${ids.t1}"] button`).first().click();
			await windowA.locator(`[data-board-post="${ids.p1}"]`).waitFor();

			const editorSel =
				'[data-sb-compose-state="open"][data-sb-compose-placement="pane-bottom"] [contenteditable="true"]';
			const editor = windowA.locator(editorSel);
			const draftText = 'Unsent board reply draft';
			await editor.fill(draftText);
			await editor.focus();
			const readerSel = '[data-wb-pane-scroll="reader"]';
			const readerScrollBefore = await scrollDown(windowA, readerSel);
			await trackActive(windowA, '__trackedComposerEditor', editorSel);
			// C1 control: mutate without notifying -> unrelated topic barrier triggers zero board reads.
			const beforeBoardCalls = countCalls(central.calls, 'listWorkspaceThreads', 'listThreadPosts');
			liveBoard = true;
			liveInbox = true;
			await topicBarrier([[windowA, win.frames]], () => central.notify('approvals'));
			expect(countCalls(central.calls, 'listWorkspaceThreads', 'listThreadPosts')).toBe(
				beforeBoardCalls,
			);
			expect(await windowA.locator(`[data-board-thread="${ids.t3}"]`).count()).toBe(0);
			expect(await windowA.locator(`[data-board-post="${ids.p2}"]`).count()).toBe(0);
			// Notify `boards` (zero click/reload/focus change) -> thread & post appear live, deeper page & composer DOM/focus/scroll stay.
			central.notify('boards');
			await windowA.locator(`[data-board-thread="${ids.t3}"]`).waitFor();
			await windowA.locator(`[data-board-post="${ids.p2}"]`).waitFor();
			expect(await windowA.locator(`[data-board-thread="${ids.t2}"]`).isVisible()).toBe(true);
			expect(await editor.innerText()).toBe(draftText);
			expect(await readScrollTop(windowA, readerSel)).toBe(readerScrollBefore);
			await expectSameActive(windowA, '__trackedComposerEditor', editorSel);

			// C1 control + notify `inbox` -> mention appears live.
			await windowA.locator('[data-boards-segment="@Mentions"]').click();
			await windowA.getByText('Existing mention').waitFor();
			expect(await windowA.getByText('Urgent live mention for you').count()).toBe(0);
			central.notify('inbox');
			await windowA.getByText('Urgent live mention for you').waitFor();

			const beforeBarrier = member.frames.length;
			central.notify('approvals');
			await expect.poll(() => member.frames.length, { timeout: 10_000 }).toBe(beforeBarrier + 1);
			for (const frame of member.frames.slice(1))
				expect(frame).toEqual({ kind: 'centralChanged', topics: ['approvals'] });
			for (const frame of win.frames.slice(1))
				expect(centralChangedSchema.safeParse(frame).success).toBe(true);
			expect(win.docLoads()).toBe(1);
			await checkPhone(windowA);
		},
	);
});

it('updates Boards-only workspaces, Manage 2-page overview, and open Members & Join Requests live on workspaces notices without wiping drafts/focus/scroll', async () => {
	const [ws1Id, ws2Id, ws3Id] = [nextId(), nextId(), nextId()].toSorted();
	if (!ws1Id || !ws2Id || !ws3Id) throw new Error('Missing workspace IDs');
	const ids = {
		ws3Thread: nextId(),
		record1: nextId(),
		record2: nextId(),
		record3: nextId(),
		member1: nextId(),
		member2: nextId(),
		membership1: nextId(),
		membership2: nextId(),
		joinReq1: nextId(),
		joinReq2: nextId(),
		requester1: nextId(),
		requester2: nextId(),
	};
	let workspaceAdded = false;
	let memberAndJoinReqAdded = false;
	let returnedUpdate = false;
	const firstOverviewGate = Promise.withResolvers<void>();
	let holdFirstOverview = true;
	let firstOverviewArrived = false;

	await runLiveCentralBrowser(
		async ({ call, body }) => {
			if (call === 'readOrganizationChangeRecords') {
				if (holdFirstOverview) {
					holdFirstOverview = false;
					firstOverviewArrived = true;
					await firstOverviewGate.promise;
				}
				return handled({
					result: 'records',
					records: [
						...(returnedUpdate ? [makeRecord(ids.record3, ws2Id, 3_000)] : []),
						...(workspaceAdded ? [makeRecord(ids.record2, ws3Id, 2_000)] : []),
						makeRecord(ids.record1, ws1Id, 1_000),
					],
					next: null,
				});
			}
			if (call === 'listOrganizationWorkspaces') {
				const parsed = personLinkCalls.listOrganizationWorkspaces.body.parse(body);
				if (parsed.after === ws1Id)
					return handled({
						workspaces: [
							makeWs(
								ws2Id,
								returnedUpdate ? 'Beta Returned' : workspaceAdded ? 'Beta Renamed' : 'Beta',
							),
							...(workspaceAdded ? [makeWs(ws3Id, 'Gamma Live')] : []),
						],
						next: null,
					});
				return handled({ workspaces: [makeWs(ws1Id, 'Alpha')], next: ws1Id });
			}
			if (call === 'workspaceMembership')
				return handled({
					result: 'membersPage',
					members: [
						makeMember(ws1Id, ids.membership1, ids.member1, ids.member1, 'workspaceManager'),
						...(memberAndJoinReqAdded
							? [makeMember(ws1Id, ids.membership2, ids.member2, ids.member1, 'workspaceOperator')]
							: []),
					],
					next: null,
				});
			if (call === 'workspaceJoinRequest')
				return handled({
					result: 'workspaceRequestsPage',
					requests: [
						makeJoinReq(ws1Id, ids.joinReq1, ids.requester1, 'Initial request'),
						...(memberAndJoinReqAdded
							? [makeJoinReq(ws1Id, ids.joinReq2, ids.requester2, 'Live join request')]
							: []),
					],
					next: null,
				});
			if (call === 'listWorkspaceThreads') {
				const parsed = personLinkCalls.listWorkspaceThreads.body.parse(body);
				return handled({
					threads:
						parsed.workspaceId === ws3Id
							? [makeThread(ws3Id, ids.ws3Thread, 'Gamma kickoff', 100, 'Live workspace thread')]
							: [],
					next: null,
				});
			}
			if (call === 'fetchPersonInbox') return handled({ items: [], next: null });
			if (call === 'listOrganizationMachines') return handled({ machines: [], next: null });
			return { kind: 'fallthrough' };
		},
		async ({ browser, central, owner }) => {
			const issuer = owner.harness.issuer;
			const [boards, mg] = await Promise.all([
				openAuthPage(browser, issuer, owner.ownerCookie),
				openAuthPage(browser, issuer, owner.ownerCookie),
			]);
			const [boardsOnly, manage] = [boards.page, mg.page];
			await Promise.all([
				boardsOnly.goto(issuer + '/organization-admin'),
				manage.goto(issuer + '/organization-admin?tab=manage'),
			]);
			// B5: leave Manage while its first overview read is in flight, return via SPA nav, release -> renders rows (never stuck on skeleton).
			await expect.poll(() => firstOverviewArrived, { timeout: 10_000 }).toBe(true);
			await manage
				.getByRole('navigation', { name: 'Signed-in navigation' })
				.locator('a[href="/people"]')
				.click();
			await manage.getByRole('table', { name: 'Members' }).waitFor();
			await manage
				.getByRole('navigation', { name: 'Signed-in navigation' })
				.locator('a[href="/organization-admin"]')
				.click();
			await manage.getByRole('tab', { name: 'Manage' }).click();
			firstOverviewGate.resolve();
			await manage.locator(`[data-workspace-row="${ws1Id}"]`).waitFor();
			await expect.poll(() => boards.frames.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
			await expect.poll(() => mg.frames.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
			await manage.getByRole('button', { name: 'Load more workspaces', exact: true }).click();
			await manage.locator(`[data-workspace-row="${ws2Id}"]`).waitFor();
			await manage.setViewportSize({ width: 1440, height: 500 });
			await manage.getByRole('button', { name: /New workspace/iu }).click();
			const nameInput: Locator = manage.locator('#workspace-name');
			await nameInput.fill('Unsent workspace draft');
			await nameInput.focus();
			const manageScrollBefore = await scrollDown(manage, 'main');
			await trackActive(manage, '__trackedCreateInput', '#workspace-name');
			// C1 control on BOTH windows: mutate without notifying -> unrelated barrier triggers zero workspace reads.
			const beforeWsCalls = countCalls(central.calls, 'listOrganizationWorkspaces');
			workspaceAdded = true;
			await topicBarrier(
				[
					[boardsOnly, boards.frames],
					[manage, mg.frames],
				],
				() => central.notify('approvals'),
			);
			expect(countCalls(central.calls, 'listOrganizationWorkspaces')).toBe(beforeWsCalls);
			expect(await manage.locator(`[data-workspace-row="${ws3Id}"]`).count()).toBe(0);
			expect(await manage.locator('#change-records tr[data-change-record-row]').count()).toBe(1);
			expect(await manage.locator('#change-records').textContent()).not.toContain('Gamma Live');
			expect(await boardsOnly.getByText('Gamma Live').count()).toBe(0);
			expect(await boardsOnly.locator(`[data-board-thread="${ids.ws3Thread}"]`).count()).toBe(0);

			// Notify `workspaces` -> Boards-only renders Gamma Live; Manage refreshes workspaces & change records while keeping draft/focus/scroll.
			central.notify('workspaces');
			await manage.locator(`[data-workspace-row="${ws3Id}"]`).waitFor();
			expect(await manage.locator(`[data-workspace-row="${ws2Id}"]`).textContent()).toContain(
				'Beta Renamed',
			);
			await expect
				.poll(() => manage.locator('#change-records tr[data-change-record-row]').count(), {
					timeout: 10_000,
				})
				.toBe(2);
			expect(await manage.locator('#change-records').textContent()).toContain('Gamma Live');
			await boardsOnly.getByText('Gamma Live').waitFor();
			await boardsOnly.locator(`[data-board-thread="${ids.ws3Thread}"]`).waitFor();
			expect(await nameInput.inputValue()).toBe('Unsent workspace draft');
			expect(await readScrollTop(manage, 'main')).toBe(manageScrollBefore);
			await expectSameActive(manage, '__trackedCreateInput', '#workspace-name');

			// Open Members sheet, type Add-member email draft, track DOM/focus/non-zero sheet scroll!
			await manage.keyboard.press('Escape');
			await manage.getByRole('button', { name: 'Members of Alpha' }).click();
			const sheet = manage.locator(`[data-sb-workspace-members="${ws1Id}"]`);
			await sheet.locator(`[data-sb-join-request="${ids.joinReq1}"]`).waitFor();
			const emailSel = '[data-sb-workspace-members] input[type="email"]';
			const emailInput = sheet.locator('input[type="email"]');
			await emailInput.fill('pending-invite@example.invalid');
			await emailInput.focus();
			const sheetScrollSel = `[data-sb-workspace-members="${ws1Id}"] .overflow-y-auto`;
			const sheetScrollBefore = await scrollDown(manage, sheetScrollSel);
			await trackActive(manage, '__trackedEmailInput', emailSel);

			// C1 control + notify `workspaces` -> unrelated topic barrier triggers zero governance reads.
			const beforeGovCalls = countCalls(
				central.calls,
				'workspaceMembership',
				'workspaceJoinRequest',
			);
			memberAndJoinReqAdded = true;
			await topicBarrier([[manage, mg.frames]], () => central.notify('approvals'));
			expect(countCalls(central.calls, 'workspaceMembership', 'workspaceJoinRequest')).toBe(
				beforeGovCalls,
			);
			expect(await sheet.locator(`[data-sb-join-request="${ids.joinReq2}"]`).count()).toBe(0);
			central.notify('workspaces');
			await sheet.locator(`[data-sb-join-request="${ids.joinReq2}"]`).waitFor();
			await sheet.locator(`[data-workspace-member-row="${ids.membership2}"]`).waitFor();
			expect(await emailInput.inputValue()).toBe('pending-invite@example.invalid');
			expect(await readScrollTop(manage, sheetScrollSel)).toBe(sheetScrollBefore);
			await expectSameActive(manage, '__trackedEmailInput', emailSel);
			// B1: leave Manage via SPA nav to /people, mutate & notify while away, return -> fresh 2-page data renders!
			await manage.keyboard.press('Escape');
			await manage.setViewportSize(desktop);
			await manage
				.getByRole('navigation', { name: 'Signed-in navigation' })
				.locator('a[href="/people"]')
				.click();
			await manage.getByRole('table', { name: 'Members' }).waitFor();
			returnedUpdate = true;
			central.notify('workspaces');
			await manage
				.getByRole('navigation', { name: 'Signed-in navigation' })
				.locator('a[href="/organization-admin"]')
				.click();
			await manage.getByRole('tab', { name: 'Manage' }).click();
			await expect
				.poll(() => manage.locator(`[data-workspace-row="${ws2Id}"]`).textContent(), {
					timeout: 10_000,
				})
				.toContain('Beta Returned');
			await expect
				.poll(() => manage.locator('#change-records tr[data-change-record-row]').count(), {
					timeout: 10_000,
				})
				.toBe(3);
			expect(boards.docLoads()).toBe(1);
			expect(mg.docLoads()).toBe(1);
			await checkPhone(manage);
		},
	);
});
