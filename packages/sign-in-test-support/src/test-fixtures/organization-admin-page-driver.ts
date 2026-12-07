import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Page, WebSocket as BrowserWebSocket } from 'playwright';
import { z } from 'zod';

import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { launchProofBrowser } from '#sign-in-test-support/test-fixtures/playwright-browser';

type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;

/** One person-link call the page's island sent on one of its links. */
export interface AdminPageCall {
	readonly call: string;
	readonly body: unknown;
}

export interface OrganizationAdminPageDriver {
	/** Fills the create form and submits it; resolves with the words the page showed. */
	readonly submitCreate: (fields: {
		readonly name: string;
		readonly description?: string;
	}) => Promise<string>;
	/** Every call the page sent over its person links, in order, including its first load. */
	readonly calls: readonly AdminPageCall[];
	/** Every answer central sent back on the page's links, in order, by call. */
	readonly answers: readonly AdminPageCall[];
	/** The create operation ID the page was served with: its first create's. */
	readonly servedOperationId: () => Promise<string>;
	/** How many person links the page opened. */
	readonly links: () => number;
	/** The URL of every person link the page opened: central's own `/ws/web`, never sign-in. */
	readonly linkUrls: readonly string[];
	/** Every web mint the page posted, with sign-in's answer status, in order. */
	readonly mints: readonly { readonly url: string; readonly status: number }[];
	readonly changeRecordLines: () => Promise<readonly string[]>;
	readonly workspaceLines: () => Promise<readonly string[]>;
	/** How many times the page reloaded itself (it does after a reported creation). */
	readonly reloads: () => number;
	/** Each workspace row's Membership cell text, once every row shows the caller's membership. */
	readonly membershipCellTexts: () => Promise<readonly string[]>;
	/**
	 * Opens the members sheet from the workspace row's `Members of <name>` action; resolves once the
	 * sheet is visible and has finished loading its members and join requests.
	 */
	readonly openMembersSheet: (workspaceName: string) => Promise<void>;
	/** The open members sheet's visible text. */
	readonly membersSheetText: () => Promise<string>;
	/**
	 * Each member row's shown role in the open sheet: the selected role (a manager's role selector) or
	 * the role badge, and whether the person may change it there.
	 */
	readonly memberRoles: () => Promise<readonly MemberRoleShown[]>;
	/**
	 * Resizes the page, lets one frame lay out, and measures sideways overflow of the page and of the
	 * open dialog (the members sheet), counting the dialog's tables whose wrapper scrolls sideways.
	 * Throws when no dialog is open.
	 */
	readonly checkViewportNoHorizontalOverflow: (
		width: number,
		height: number,
	) => Promise<ViewportOverflow>;
}

/** Sideways overflow of the page and of its open dialog at one viewport size. */
export interface ViewportOverflow {
	readonly scrollWidth: number;
	readonly innerWidth: number;
	readonly sheetScrollWidth: number;
	readonly sheetClientWidth: number;
	/** Tables in the dialog whose wrapper is wider inside than it shows. */
	readonly overflowingDialogTables: number;
}

/** One member row's role as the members sheet shows it. */
export interface MemberRoleShown {
	readonly role: string;
	readonly changeable: boolean;
}

export interface OrganizationAdminBrowser {
	/** A new tab on `/organization-admin`, once its island has loaded central's overview. */
	readonly openPage: () => Promise<OrganizationAdminPageDriver>;
	readonly close: () => Promise<void>;
}

const callFrameSchema = z.looseObject({
	kind: z.literal('callCentral'),
	request: z.looseObject({
		call: z.string(),
		envelope: z.looseObject({ body: z.unknown() }),
	}),
});

const replyFrameSchema = z.looseObject({
	kind: z.literal('centralCallReply'),
	result: z.looseObject({
		kind: z.literal('answered'),
		reply: z.looseObject({
			call: z.string(),
			envelope: z.looseObject({ body: z.unknown() }),
		}),
	}),
});
const islandStateSchema = z.looseObject({ operationId: z.string() });

/** The page's own status words, reported from inside the page so a reload cannot lose them. */
const statusBinding = 'reportOrganizationAdminStatus';
const statusObserverScript = `(() => {
	let last = '';
	const report = () => {
		const text = document.getElementById('status')?.textContent ?? '';
		if (text !== '' && text !== last) window.${statusBinding}(text);
		last = text;
	};
	new MutationObserver(report).observe(document, { subtree: true, childList: true, characterData: true });
})();`;

/** The Membership column of a `WorkspacesPanel` row: Name, Description, ID, Status, Membership. */
const membershipColumnIndex = 4;

/** Resolves once the island has shown central's overview, or its words for why there is none. */
async function overviewShown(page: Page): Promise<void> {
	await page.waitForFunction(
		() =>
			document.querySelector('[data-sb-view="workspaces"]') !== null &&
			(document.querySelector('#change-records tr[data-change-record-row]') !== null ||
				(document.getElementById('status')?.textContent ?? '') !== ''),
	);
}

/**
 * The served `/organization-admin` page in real Chromium, as a person uses it: the delivered
 * island bundle mints each person link's web token at sign-in with the session cookie, then
 * dials central's own `/ws/web` directly (the page's CSP names only that origin), and every
 * answer comes from central. Only the person at the keyboard is stood in for.
 */
export async function startOrganizationAdminBrowser(props: {
	readonly harness: Harness;
	readonly cookie: string;
}): Promise<OrganizationAdminBrowser> {
	const { harness } = props;
	const proof = await launchProofBrowser({
		evidence: await mkdtemp(path.join(tmpdir(), '2026-11-organization-admin-browser-')),
		origin: harness.issuer,
		width: 1280,
	});
	try {
		await installOrganizationBrowserCookie({
			page: proof,
			issuer: harness.issuer,
			cookie: props.cookie,
		});
	} catch (error) {
		return withNativeBrowserCleanup(
			() => Promise.reject(error),
			() => proof.close(),
		);
	}
	let unused: Page | null = proof.page;
	return {
		async openPage(): Promise<OrganizationAdminPageDriver> {
			const page = unused ?? (await proof.context.newPage());
			unused = null;
			const calls: AdminPageCall[] = [];
			const answers: AdminPageCall[] = [];
			const statuses: string[] = [];
			let statusWaiter: (() => void) | null = null;
			let links = 0;
			let loads = 0;
			const linkUrls: string[] = [];
			const mints: { readonly url: string; readonly status: number }[] = [];
			page.on('response', (answer): void => {
				if (
					/\/api\/fleet\/organizations\/[^/]+\/ws\/web-token$/u.test(new URL(answer.url()).pathname)
				)
					mints.push({ url: answer.url(), status: answer.status() });
			});
			page.on('websocket', (socket: BrowserWebSocket): void => {
				links += 1;
				linkUrls.push(socket.url());
				socket.on('framesent', (frame): void => {
					if (typeof frame.payload !== 'string') return;
					const parsed = callFrameSchema.safeParse(JSON.parse(frame.payload));
					if (parsed.success)
						calls.push({
							call: parsed.data.request.call,
							body: parsed.data.request.envelope.body,
						});
				});
				socket.on('framereceived', (frame): void => {
					if (typeof frame.payload !== 'string') return;
					const parsed = replyFrameSchema.safeParse(JSON.parse(frame.payload));
					if (parsed.success)
						answers.push({
							call: parsed.data.result.reply.call,
							body: parsed.data.result.reply.envelope.body,
						});
				});
			});
			page.on('load', (): void => {
				loads += 1;
			});
			await page.exposeBinding(statusBinding, (_source, text: unknown): void => {
				if (typeof text !== 'string') return;
				statuses.push(text);
				statusWaiter?.();
			});
			await page.addInitScript(statusObserverScript);
			const response = await page.goto(`${harness.issuer}/organization-admin`);
			if (response?.status() !== 200)
				throw new Error(`Admin page answered ${String(response?.status())}`);
			await overviewShown(page);
			return {
				calls,
				answers,
				servedOperationId: async (): Promise<string> =>
					islandStateSchema.parse(
						JSON.parse(
							(await page
								.locator('[data-island-state]')
								.first()
								.getAttribute('data-island-state')) ?? 'null',
						),
					).operationId,
				links: () => links,
				linkUrls,
				mints,
				reloads: () => loads - 1,
				changeRecordLines: () =>
					page
						.locator('#change-records tr[data-change-record-row]')
						.evaluateAll((rows) =>
							rows.map((row) => row.getAttribute('data-change-record-line') ?? ''),
						),
				workspaceLines: () =>
					page.locator('#workspaces tr[data-workspace-row]').evaluateAll((rows) =>
						rows.map((row) => {
							const cells = row.querySelectorAll('td');
							const name = cells[0]?.textContent?.trim() ?? '';
							const id = cells[2]?.querySelector('code')?.textContent?.trim() ?? '';
							const state = cells[3]?.textContent?.trim() ?? '';
							return `${name} (${state})${id}`;
						}),
					),
				async membershipCellTexts(): Promise<readonly string[]> {
					// The column and its badges appear once the page's membership ports have started.
					await page.waitForFunction(
						(column) =>
							Array.from(document.querySelectorAll('#workspaces tr[data-workspace-row]')).every(
								(row) => (row.querySelectorAll('td')[column]?.textContent?.trim() ?? '') !== '',
							),
						membershipColumnIndex,
					);
					return page
						.locator('#workspaces tr[data-workspace-row]')
						.evaluateAll(
							(rows, column) =>
								rows.map((row) => row.querySelectorAll('td')[column]?.textContent?.trim() ?? ''),
							membershipColumnIndex,
						);
				},
				async openMembersSheet(workspaceName): Promise<void> {
					await page
						.getByRole('button', { name: `Members of ${workspaceName}`, exact: true })
						.click();
					await page.getByRole('dialog').waitFor({ state: 'visible' });
					// Loading rows and the join requests' skeleton carry aria-busy until central answers.
					await page.waitForFunction(() => {
						const sheet = document.querySelector('[role="dialog"]');
						return sheet !== null && sheet.querySelector('[aria-busy="true"]') === null;
					});
				},
				membersSheetText: async (): Promise<string> =>
					(await page.getByRole('dialog').textContent()) ?? '',
				memberRoles: (): Promise<readonly MemberRoleShown[]> =>
					page
						.getByRole('dialog')
						.locator('[data-workspace-member-row]')
						.evaluateAll((rows) =>
							rows.map((row): MemberRoleShown => {
								const roleCell = row.querySelectorAll('td')[1];
								const selector = roleCell?.querySelector('select');
								if (selector instanceof HTMLSelectElement)
									return {
										role: selector.selectedOptions[0]?.textContent?.trim() ?? '',
										changeable: !selector.disabled,
									};
								return { role: roleCell?.textContent?.trim() ?? '', changeable: false };
							}),
						),
				async checkViewportNoHorizontalOverflow(width, height): Promise<ViewportOverflow> {
					await page.setViewportSize({ width, height });
					return page.evaluate(
						() =>
							new Promise<ViewportOverflow>((resolveLayout, rejectLayout): void => {
								requestAnimationFrame((): void => {
									const dialog = document.querySelector('[role="dialog"]');
									if (dialog === null) {
										rejectLayout(new Error('No open dialog to measure'));
										return;
									}
									// A table scrolls inside its wrapper (`[data-slot="table-container"]`).
									const overflowingDialogTables = Array.from(
										dialog.querySelectorAll('table'),
									).filter((table) => {
										const wrapper = table.parentElement;
										return wrapper !== null && wrapper.scrollWidth > wrapper.clientWidth;
									}).length;
									resolveLayout({
										scrollWidth: document.documentElement.scrollWidth,
										innerWidth: window.innerWidth,
										sheetScrollWidth: dialog.scrollWidth,
										sheetClientWidth: dialog.clientWidth,
										overflowingDialogTables,
									});
								});
							}),
					);
				},
				async submitCreate(fields): Promise<string> {
					if ((await page.locator('#create-workspace').count()) === 0) {
						// The Request Bar renders its own `New workspace` chip: use the panel's button.
						await page
							.locator('[data-sb-view="workspaces"]')
							.getByRole('button', { name: 'New workspace', exact: true })
							.click();
						await page.locator('#workspace-name').waitFor();
					}
					await page.locator('#workspace-name').fill(fields.name);
					await page.locator('#workspace-description').fill(fields.description ?? '');
					const reported = new Promise<void>((resolveReported): void => {
						statusWaiter = (): void => {
							statusWaiter = null;
							resolveReported();
						};
					});
					const reloaded = page.waitForEvent('load');
					await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
					await reported;
					const shown = statuses.at(-1) ?? '';
					// A reported creation reloads the page; wait for its island to load again.
					if (shown === 'Workspace created.') {
						await reloaded;
						await overviewShown(page);
					} else void reloaded.catch((): void => undefined);
					return shown;
				},
			};
		},
		close: () => proof.close(),
	};
}
