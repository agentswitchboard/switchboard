import { lstat, mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { personLinkCalls, type WireApprovalRequestView } from '@agent-collaboration/sign-in-core';
import { chromium, devices, webkit, type Browser, type Page } from 'playwright';

import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import {
	acceptLocalInvitations,
	ensureLocalOwnerOrganization,
	inviteLocalPerson,
} from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import { writePrivatePerformanceReport } from '#sign-in-test-support/test-fixtures/page-performance-observation';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	startStandInCentralApprovals,
	type StandInCallResult,
} from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';
import type { StandInPortalApproval } from '#sign-in-test-support/test-fixtures/stand-in-central-portal-approvals';
import {
	installPageObservers,
	isWebKitScreenshotConsoleError,
	measureFramePacing,
	observeLayout,
	readShiftWindow,
	restoreScroll,
	scrollActiveOwner,
	waitAnimationFrames,
} from '#sign-in-test-support/ui-taste/ui-taste-browser-probes';
import {
	evaluateUiTasteReport,
	journeyRoutes,
	viewportFor,
	type Beat,
	type Engine,
	type FramePacing,
	type JourneyName,
	type JourneyObservation,
	type Screenshot,
	type UiTasteReport,
	type ViewportProfile,
} from '#sign-in-test-support/ui-taste/ui-taste-contracts';
import { renderStoryboardContactSheetHtml } from '#sign-in-test-support/ui-taste/ui-taste-storyboard-html';

export class UiTastePrerequisiteError extends Error {}
export function classifyLaunchError(engine: Engine, error: unknown): unknown {
	return engine === 'webkit' &&
		error instanceof Error &&
		/Executable doesn't exist at /u.test(error.message)
		? new UiTastePrerequisiteError('WebKit is missing. Run pnpm exec playwright install webkit.', {
				cause: error,
			})
		: error;
}

type Host = UiTasteReport['host'];
interface Target {
	readonly issuer: string;
	readonly ownerCookie: string;
	readonly host: Host;
}
interface BrowserTarget extends Target {
	readonly browser: Browser;
	readonly engine: Engine;
	readonly timeoutMs: number;
}
interface JourneyTarget extends BrowserTarget {
	readonly beforeNavigate?: (page: Page) => Promise<void>;
	readonly journey: JourneyName;
	readonly viewportProfile: ViewportProfile;
}
export interface StoryboardOptions {
	readonly engines: readonly Engine[];
	readonly viewportProfiles: readonly ViewportProfile[];
	readonly journeys: readonly JourneyName[];
	readonly host: Host;
	readonly evidenceDir: string | null;
	readonly timeoutMs: number;
}

const storyboardPortalApprovalId = '019a3dce-2000-7000-8000-000000009500';
const designWorkspaceId = '019a3dce-2000-7000-8000-0000000000c1';
const releaseWorkspaceId = '019a3dce-2000-7000-8000-0000000000c2';
const releaseWorkspaceName = 'Release Operations';

function waitingApprovals(): WireApprovalRequestView[] {
	const sessionId = controlledSignInIds.nextId();
	return [
		'Run unit tests',
		'Review workspace settings',
		'Build the preview',
		'Open the report',
		'Compare recent changes',
		'Verify production routing',
		'Check deployment manifest',
	].map((title, index): WireApprovalRequestView => ({
		kind: 'providerApproval',
		requestId: controlledSignInIds.nextId(),
		sessionId,
		offer: {
			title,
			description: null,
			subject: null,
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
		state: { kind: 'waiting', status: 'pending' },
		window: {
			raisedAt: '2029-12-31T23:00:00Z',
			// Earliest deadline keeps row 1 as a provider approval so the Portal approval sorts 2nd.
			deadline: index === 0 ? '2098-12-31T00:00:00Z' : '2099-01-01T00:00:00Z',
		},
	}));
}

function waitingPortalApprovals(personId: string): readonly StandInPortalApproval[] {
	return [
		{
			storedArguments: JSON.stringify({
				to: 'ops@example.invalid',
				subject: 'Q4 release checklist',
				draftId: 'draft-4091',
				attachSummary: true,
			}),
			approval: {
				approvalId: storyboardPortalApprovalId,
				operationId: '019a3dce-2000-7000-8000-000000009501',
				workspaceId: designWorkspaceId,
				caller: { kind: 'workspaceBot', botId: '019a3dce-2000-7000-8000-00000000b077' },
				attachmentId: '019a3dce-2000-7000-8000-000000009502',
				alias: 'gmail_personal',
				toolName: 'send_draft',
				accountId: '019a3dce-2000-7000-8000-000000009503',
				intentDigest: 'storyboard-portal-digest',
				requiredApproverPersonId: personId,
				state: 'pending',
				resolutionReason: null,
				decidedByPersonId: null,
				decidedAt: null,
				consumedAt: null,
				createdAt: '2029-12-31T23:00:00Z',
				expiresAt: '2098-12-31T12:00:00Z',
			},
		},
	];
}
const designThreads = [
	[
		'Agree on the handoff between the mobile inbox and the thread reader when returning from a reply',
		'Keep the selected thread in view.',
	],
	['Workspace navigation', 'The sidebar labels are ready for review.'],
	['Keyboard shortcuts for review', 'Added the shortcut list to the draft.'],
	['Empty inbox illustration', 'Try the outline version first.'],
	['Invite flow copy', 'The invitation now names the workspace.'],
	['Search result highlights', 'Use the same emphasis in both views.'],
	['Account menu polish', 'Updated spacing around the avatar.'],
	['First session walkthrough', 'The revised prototype is ready.'],
	['Review the new icon set', 'Compare both sizes in dark mode.'],
	['Thread status labels', 'Waiting and resolved need distinct wording.'],
	['Reply composer layout', 'Test a long reply on a small screen.'],
	['Audit focus indicators', 'Added examples for keyboard navigation.'],
	['Workspace settings', 'Grouped the member controls together.'],
	['Notification preferences', 'Confirm the quiet hours wording.'],
	['Usability study notes', 'Three participants tried the new inbox.'],
].map(([title, lastPostPreview], index) => ({
	workspaceId: designWorkspaceId,
	threadId: `019a3dce-2000-7000-8000-${String(index + 1).padStart(12, '0')}`,
	title,
	state: 'active',
	postCount: index + 2,
	lastActivityAtMs: 1_796_000_000_000 - index * 60_000,
	lastPostAtMs: 1_796_000_000_000 - index * 60_000,
	lastPostPreview,
	seatedActors: [],
}));

const releaseGrant = {
	workspaceId: releaseWorkspaceId,
	workspaceName: releaseWorkspaceName,
	state: 'active',
	updatedAtMillis: 2,
};
const designGrant = {
	workspaceId: designWorkspaceId,
	workspaceName: 'Design',
	state: 'active',
	updatedAtMillis: 1,
};
const storyboardMachines = [
	{
		machineId: '019a3dce-2000-7000-8000-0000000000b1',
		enrollmentId: '019a3dce-2000-7000-8000-0000000000e1',
		enrollmentGeneration: 2,
		label: 'workstation-pro.local',
		state: 'active',
		presence: { kind: 'unknown' },
		allowedWorkspaces: [releaseGrant, { ...designGrant, state: 'withdrawn' }],
		createdAtMillis: 1,
		updatedAtMillis: 2,
	},
	{
		machineId: '019a3dce-2000-7000-8000-0000000000b2',
		enrollmentId: '019a3dce-2000-7000-8000-0000000000e2',
		enrollmentGeneration: 1,
		label: 'build-runner.local',
		state: 'active',
		presence: { kind: 'unknown' },
		allowedWorkspaces: [releaseGrant, designGrant],
		createdAtMillis: 1,
		updatedAtMillis: 2,
	},
];

function answerDirectoryRead({ call, body }: { call: string; body: unknown }): StandInCallResult {
	switch (call) {
		case 'listWorkspaceThreads': {
			const { workspaceId } = personLinkCalls.listWorkspaceThreads.body.parse(body);
			return {
				kind: 'handled',
				body: personLinkCalls.listWorkspaceThreads.answer.parse({
					threads: workspaceId === designWorkspaceId ? designThreads : [],
					next: null,
				}),
			};
		}
		case 'listOrganizationMachines':
		case 'listOrganizationWorkspaces':
		case 'readOrganizationChangeRecords':
		case 'fetchPersonInbox': {
			personLinkCalls[call].body.parse(body);
			const replies = {
				listOrganizationMachines: { machines: storyboardMachines, next: null },
				listOrganizationWorkspaces: {
					workspaces: [
						{
							workspace: {
								workspaceId: designWorkspaceId,
								name: 'Design',
								description: '',
								state: 'active',
							},
							callerMembership: 'activeManager',
						},
						{
							workspace: {
								workspaceId: releaseWorkspaceId,
								name: releaseWorkspaceName,
								description: '',
								state: 'active',
							},
							callerMembership: 'activeManager',
						},
					],
					next: null,
				},
				readOrganizationChangeRecords: { result: 'records', records: [], next: null },
				fetchPersonInbox: { items: [], next: null },
			};
			return { kind: 'handled', body: personLinkCalls[call].answer.parse(replies[call]) };
		}
		default:
			return { kind: 'fallthrough' };
	}
}

async function seedDirectory(
	harness: Awaited<ReturnType<typeof startLocalAuthHarness>>,
): Promise<string> {
	await signInConfirmedPeopleBrowser({ harness, email: 'owner@example.invalid' });
	const organizationId = await ensureLocalOwnerOrganization(harness);
	const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{}',
	});
	if (!bootstrap.ok || !(await peoplePost(harness, 'set-active', { organizationId })).ok)
		throw new Error('Owner organization bootstrap failed');
	await harness.settleDeferredWork();
	harness.centralProvisioning.replyWith('provisioned');
	const member = 'bob@example.invalid';
	await [
		'browser-member-001@example.invalid',
		'sam@example.invalid',
		'lee@example.invalid',
		member,
	].reduce(async (previous, email) => {
		await previous;
		await inviteLocalPerson({ ...harness, email });
	}, Promise.resolve());
	const ownerCookie = harness.cookie();
	await signInConfirmedPeopleBrowser({ harness, email: member });
	await acceptLocalInvitations({ ...harness, email: member });
	await harness.settleDeferredWork();
	return ownerCookie;
}

export async function withUiTasteTarget<Result>(
	host: Host,
	exercise: (target: Target) => Promise<Result>,
): Promise<Result> {
	const central = await startStandInCentralApprovals({
		views: waitingApprovals(),
		portalApprovals: waitingPortalApprovals,
		endedAt: '2030-01-01T00:00:00Z',
		onCall: answerDirectoryRead,
	});
	try {
		const harness = await startLocalAuthHarness({
			host,
			turnstileSecret: 'published-test',
			centralWebSocketOrigin: central.webSocketOrigin,
		});
		try {
			const ownerCookie = await seedDirectory(harness);
			const result = await exercise({
				host: harness.signInHost,
				issuer: harness.issuer,
				ownerCookie,
			});
			if (central.violations.length > 0)
				throw new Error('Central rejected a storyboard protocol frame');
			return result;
		} finally {
			await harness.close();
		}
	} finally {
		await central.close();
	}
}

export async function withUiTasteBrowser<Result>(
	target: Target,
	options: { engine: Engine; timeoutMs: number },
	exercise: (session: BrowserTarget) => Promise<Result>,
): Promise<Result> {
	const { engine, timeoutMs } = options;
	let browser: Browser;
	try {
		browser = await (engine === 'webkit' ? webkit : chromium).launch({ timeout: timeoutMs });
	} catch (error) {
		throw classifyLaunchError(engine, error);
	}
	try {
		return await exercise({ ...target, browser, engine, timeoutMs });
	} finally {
		await browser.close();
	}
}

const turnstileStylesheetPath = '/__ui-taste-turnstile-stub.css';
const turnstileStubScript = `
window.turnstile = {
	render(container, options) {
		if (!document.querySelector('link[data-ui-taste-turnstile-css]')) {
			const link = document.createElement('link');
			link.rel = 'stylesheet';
			link.href = '${turnstileStylesheetPath}';
			link.setAttribute('data-ui-taste-turnstile-css', '');
			document.head.append(link);
		}
		const widget = document.createElement('div');
		widget.setAttribute('data-ui-taste-turnstile-stub', '');
		widget.dataset.size = options?.size ?? 'normal';
		widget.className = 'sb-ui-taste-turnstile-stub';
		for (const label of ['Verification ready', 'Turnstile']) {
			const span = document.createElement('span');
			span.textContent = label;
			widget.append(span);
		}
		container.replaceChildren(widget);
		return 'fixture-widget';
	},
	reset() {},
	execute() {},
};
window.onSignInTurnstileReady();`;

async function waitForRoute(page: Page, journey: JourneyName): Promise<void> {
	switch (journey) {
		case 'sign-in-landing':
			await page.locator('[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]').waitFor();
			await page.waitForFunction((): boolean => {
				const stub = document.querySelector(
					'[data-sign-in-island-mounted] [data-ui-taste-turnstile-stub]',
				);
				return (
					stub !== null &&
					stub.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
					getComputedStyle(stub).minWidth === '300px'
				);
			});
			break;
		case 'approvals':
			await page.locator('[data-approval-row]').nth(7).waitFor();
			await page
				.locator(`[data-approval-row="${storyboardPortalApprovalId}"]`)
				.getByText('Design', { exact: true })
				.waitFor();
			break;
		case 'workspaces':
			await page.locator('[data-sb-view="boards-inbox"]').waitFor();
			await page
				.locator('[data-sb-view="boards-inbox"] [data-boards-segment="Inbox"]')
				.filter({ hasText: /Inbox\s*15$/u })
				.waitFor();
			await page
				.locator(`[data-board-workspace-group="${designWorkspaceId}"] [data-board-thread]`)
				.nth(14)
				.waitFor();
			break;
		case 'people':
			await page
				.getByRole('button', { name: 'Look up browser-member-001@example.invalid', exact: true })
				.waitFor();
			await page
				.getByRole('button', { name: 'Look up bob@example.invalid', exact: true })
				.waitFor();
			break;
		case 'security':
			await page
				.locator('[data-sb-view="security"]:not(:has([aria-busy="true"]))')
				.getByText('No passkeys yet.', { exact: true })
				.waitFor();
			break;
		case 'machines': {
			const rows = page.locator('main [aria-busy="false"] [data-machine-row]');
			await rows.nth(1).waitFor();
			await rows.first().getByText(releaseWorkspaceName, { exact: true }).waitFor();
			break;
		}
	}
	await page.waitForFunction(
		() =>
			document.fonts.status === 'loaded' &&
			!Array.from(document.fonts).some(
				(face) =>
					face.family.replaceAll(/["']/gu, '').trim().toLowerCase() === 'inter' &&
					face.status === 'loading',
			),
		undefined,
		{ timeout: 3000 },
	);
	await waitAnimationFrames(page, 4);
}

export interface StoryboardPage {
	readonly page: Page;
	readonly errors: { consoleErrors: number; pageErrors: number };
	readonly expectSingleWebKitScreenshotCspConsole: (armed: boolean) => void;
}

export async function withStoryboardPage<Result>(
	target: JourneyTarget,
	exercise: (session: StoryboardPage) => Promise<Result>,
): Promise<Result> {
	const { browser, engine, timeoutMs, journey, viewportProfile, issuer } = target;
	const { width, height, ...settings } = viewportFor(engine, viewportProfile);
	const iphone =
		engine === 'webkit' && viewportProfile === 'phone-portrait'
			? devices['iPhone 15 Pro']
			: undefined;
	if (engine === 'webkit' && viewportProfile === 'phone-portrait' && !iphone)
		throw new Error('Missing iPhone 15 Pro device profile');
	const context = await browser.newContext({
		...iphone,
		...settings,
		viewport: { width, height },
		colorScheme: 'dark',
		serviceWorkers: 'block',
	});
	const deadline = AbortSignal.timeout(timeoutMs);
	const expire = (): void => {
		void context.close({ reason: `Storyboard timeout on ${journey}` }).catch(() => undefined);
	};
	deadline.addEventListener('abort', expire, { once: true });
	try {
		context.setDefaultTimeout(timeoutMs);
		if (journey !== 'sign-in-landing')
			await installOrganizationBrowserCookie({
				page: { context },
				issuer,
				cookie: target.ownerCookie,
			});
		const page = await context.newPage();
		const errors = { consoleErrors: 0, pageErrors: 0 };
		let expectingStyleError = false;
		const expectSingleWebKitScreenshotCspConsole = (armed: boolean): void => {
			expectingStyleError = engine === 'webkit' && armed;
		};
		page.on('pageerror', () => {
			errors.pageErrors += 1;
		});
		page.on('console', (message) => {
			if (expectingStyleError && isWebKitScreenshotConsoleError(message.type(), message.text())) {
				expectingStyleError = false;
				return;
			}
			if (message.type() === 'error') errors.consoleErrors += 1;
		});
		if (engine === 'chromium') {
			const cdp = await context.newCDPSession(page);
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
		}
		await installPageObservers(page, engine);
		await page.route(new URL(turnstileStylesheetPath, issuer).href, (route) =>
			route.fulfill({
				contentType: 'text/css; charset=utf-8',
				body: '.sb-ui-taste-turnstile-stub{box-sizing:border-box;min-width:300px;width:100%;height:65px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;border-radius:6px;border:1px solid #30363d;background:#161b22;color:#8b949e;font-size:12px;}',
			}),
		);
		await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) =>
			route.fulfill({
				contentType: 'application/javascript',
				body: turnstileStubScript,
			}),
		);
		const url = new URL(journeyRoutes[journey], issuer);
		await target.beforeNavigate?.(page);
		const response = await page.goto(url.href);
		if (response?.status() !== 200 || new URL(page.url()).pathname !== url.pathname)
			throw new Error(`Failed to load ${journey}`);
		await waitForRoute(page, journey);
		const result = await exercise({ page, errors, expectSingleWebKitScreenshotCspConsole });
		deadline.throwIfAborted();
		return result;
	} finally {
		deadline.removeEventListener('abort', expire);
		await context.close();
	}
}

type CaptureBeat = (beat: Beat) => Promise<void>;

async function waitForSettledAnimations(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const finite = document
			.getAnimations()
			.filter(
				(animation) =>
					animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
			);
		if (finite.length === 0) return;
		const deadline = AbortSignal.timeout(500);
		await Promise.race([
			Promise.allSettled(finite.map((animation) => animation.finished)),
			new Promise<void>((resolve) => {
				deadline.addEventListener('abort', () => resolve(), { once: true });
			}),
		]);
	});
	await waitAnimationFrames(page, 2);
}

/** By thumb where the phone's floating button shows, by shortcut on the desktop. */
async function openAgent(page: Page): Promise<void> {
	const floatingButton = page.locator('[data-sb-phone-agent-fab]');
	if (await floatingButton.isVisible()) await floatingButton.click();
	else await page.keyboard.press('Control+k');
}

async function transition(page: Page, journey: JourneyName, capture: CaptureBeat): Promise<void> {
	const passkeyButton = page.getByRole('button', { name: 'Continue with Passkey', exact: true });
	const agentInput = page.getByRole('combobox', { name: 'Ask Switchboard' });
	const queue = page.locator('[data-approval-row]');
	const selectedRequest =
		journey === 'approvals' ? await queue.nth(1).getAttribute('data-approval-row') : null;
	const inbox = page.locator('[data-boards-segment="Inbox"]');
	const allThreads = page.locator('[data-boards-segment="All"]');
	switch (journey) {
		case 'sign-in-landing':
			await passkeyButton.focus();
			break;
		case 'approvals':
			await queue.nth(1).click();
			break;
		case 'workspaces':
			await allThreads.click();
			break;
		case 'machines':
		case 'security':
			await openAgent(page);
			break;
		case 'people':
			await page.getByRole('button', { name: 'Look up bob@example.invalid', exact: true }).click();
			break;
	}
	if (journey !== 'people') await capture('02-mid-transition');
	switch (journey) {
		case 'sign-in-landing':
			await page.locator('[data-sb-view="sign-in-card"] button:focus').waitFor();
			break;
		case 'approvals':
			if (selectedRequest !== storyboardPortalApprovalId)
				throw new Error(
					`Expected 2nd approval row to be Portal ${storyboardPortalApprovalId}, got ${String(selectedRequest)}`,
				);
			await page
				.locator(
					`[data-approvals-card-item="${selectedRequest}"][data-approvals-card-selected="true"] [data-sb-approval-card="${selectedRequest}"][data-sb-approval-kind="portalToolApproval"] [data-sb-portal-arguments-summary]`,
				)
				.waitFor();
			break;
		case 'workspaces':
			await page.locator('[data-boards-segment="All"][aria-selected="true"]').waitFor();
			break;
		case 'machines':
		case 'security':
			await agentInput.waitFor();
			break;
		case 'people':
			await page
				.locator('[aria-label="Membership result"]')
				.filter({ hasText: 'Member · Member' })
				.waitFor();
			await page.locator('#membership-email').scrollIntoViewIfNeeded();
			break;
	}
	await waitAnimationFrames(page, 4);
	await capture('03-settled');
	switch (journey) {
		case 'sign-in-landing':
			await passkeyButton.blur();
			break;
		case 'approvals': {
			const back = page.getByRole('button', { name: 'Back to Queue' });
			if (await back.isVisible()) await back.click();
			else {
				await queue.first().click();
				await page.locator('[data-approval-row][aria-pressed="true"]').first().waitFor();
			}
			await queue.first().waitFor();
			break;
		}
		case 'workspaces':
			await inbox.click();
			await page.locator('[data-boards-segment="Inbox"][aria-selected="true"]').waitFor();
			break;
		case 'machines':
		case 'security':
			await agentInput.press('Escape');
			await page.locator('[data-agent-openness="folded"]').waitFor({ state: 'attached' });
			break;
		case 'people':
			await page.locator('#membership-email').clear();
			await page.locator('#membership-email').blur();
			break;
	}
	await restoreScroll(page);
	await capture('04-return');
}

interface TransitionSteps {
	readonly sampleFrames: () => Promise<FramePacing>;
	readonly runTransition: (capture: CaptureBeat) => Promise<void>;
	readonly waitForSettledAnimations: () => Promise<void>;
	readonly readShifts: () => ReturnType<typeof readShiftWindow>;
	readonly capture: CaptureBeat;
}

const noOpCapture = (): Promise<void> => Promise.resolve();

export async function measureIsolatedTransition(
	steps: TransitionSteps,
): Promise<Pick<JourneyObservation, 'framePacing' | 'interactionCls' | 'cspViolations'>> {
	// Measure the first interaction before PNG readback and encoding can stall a frame.
	const [framePacing] = await Promise.all([steps.sampleFrames(), steps.runTransition(noOpCapture)]);
	const { cls: interactionCls } = await steps.readShifts();
	await steps.runTransition(async (beat) => {
		if (beat === '03-settled' || beat === '04-return') await steps.waitForSettledAnimations();
		await steps.capture(beat);
	});
	const { cspViolations } = await steps.readShifts();
	return { framePacing, interactionCls, cspViolations };
}

export async function recordJourney(
	target: JourneyTarget,
	evidenceDir: string,
): Promise<JourneyObservation> {
	const { journey, engine, viewportProfile } = target;
	const viewport = viewportFor(engine, viewportProfile);
	return withStoryboardPage(
		target,
		async ({ page, errors, expectSingleWebKitScreenshotCspConsole }) => {
			const screenshots: Screenshot[] = [];
			const expectStyleToggle = (armed: boolean): Promise<void> =>
				page.evaluate(
					(enabled) => window.switchboardShiftMeter.setExpectWebKitScreenshotStyleToggle(enabled),
					armed,
				);
			const capture = async (beat: Beat): Promise<void> => {
				const file = `${engine}-${viewportProfile}-${journey}-${beat}.png`;
				let png: Buffer;
				try {
					if (engine === 'webkit') {
						await expectStyleToggle(true);
						expectSingleWebKitScreenshotCspConsole(true);
					}
					png = await page.screenshot({ type: 'png' });
				} finally {
					if (engine === 'webkit') {
						expectSingleWebKitScreenshotCspConsole(false);
						await expectStyleToggle(false);
					}
				}
				await writeFile(path.join(evidenceDir, file), png, { mode: 0o600, flag: 'wx' });
				screenshots.push({ beat, file, byteLength: png.byteLength });
			};
			const layout = await observeLayout(page);
			const { cls: pageLoadCls } = await readShiftWindow(page);
			await capture('01-before');
			const scroll = await scrollActiveOwner(page, engine === 'webkit' && viewport.isMobile);
			if (journey === 'people') await capture('02-mid-transition');
			await restoreScroll(page);
			const measurements = await measureIsolatedTransition({
				sampleFrames: (): Promise<FramePacing> =>
					measureFramePacing(page, engine === 'chromium' ? 4 : null),
				runTransition: (captureBeat: CaptureBeat): Promise<void> =>
					transition(page, journey, captureBeat),
				waitForSettledAnimations: () => waitForSettledAnimations(page),
				readShifts: (): ReturnType<typeof readShiftWindow> => readShiftWindow(page),
				capture,
			});
			return {
				journey,
				engine,
				viewport,
				viewportProfile,
				...layout,
				...scroll,
				...errors,
				...measurements,
				pageLoadCls,
				screenshots,
			};
		},
	);
}

export async function runStoryboard(
	options: StoryboardOptions,
): Promise<{ report: UiTasteReport; evidenceDir: string }> {
	const evidenceDir =
		options.evidenceDir ?? (await mkdtemp(path.join(tmpdir(), 'switchboard-ui-taste-')));
	await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
	const directory = await lstat(evidenceDir);
	if (
		!directory.isDirectory() ||
		(directory.mode & 0o077) !== 0 ||
		(await readdir(evidenceDir)).length > 0
	)
		throw new Error('Use a new or empty private (0700) evidence directory.');
	const observations: JourneyObservation[] = [];
	// Every signed-in document mints a person-link token, so one owner running every engine passes
	// the product's per-minute limit. Each engine signs in to its own host.
	const hosts = await options.engines.reduce(
		async (previous, engine) => [
			...(await previous),
			await withUiTasteTarget(options.host, async (target) => {
				await withUiTasteBrowser(
					target,
					{ engine, timeoutMs: options.timeoutMs },
					async (browser) => {
						const cases = options.viewportProfiles.flatMap((viewportProfile) =>
							options.journeys.map((journey) => ({ ...browser, viewportProfile, journey })),
						);
						await cases.reduce(async (prior, scenario) => {
							await prior;
							try {
								observations.push(await recordJourney(scenario, evidenceDir));
							} catch (error) {
								throw new Error(
									`${engine} ${scenario.viewportProfile} ${scenario.journey} failed. Evidence in ${evidenceDir}. ${error instanceof Error ? error.message : String(error)}`,
									{ cause: error },
								);
							}
						}, Promise.resolve());
					},
				);
				return target.host;
			}),
		],
		Promise.resolve<Host[]>([]),
	);
	const [host] = hosts;
	if (host === undefined) throw new Error('No storyboard engine was selected');
	const report = evaluateUiTasteReport(host, observations);
	await writePrivatePerformanceReport(
		path.join(evidenceDir, 'ui-taste-report.json'),
		JSON.stringify(report, null, 2) + '\n',
	);
	await writePrivatePerformanceReport(
		path.join(evidenceDir, 'storyboard-index.html'),
		renderStoryboardContactSheetHtml(report),
	);
	return { report, evidenceDir };
}
