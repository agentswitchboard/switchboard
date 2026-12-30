// @vitest-environment jsdom
import { createWorkbenchLayoutStore } from '@agent-collaboration/switchboard-ui/shell';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { browserAgentSurfaceStorage } from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
import { approvalsSessionFactors } from '#sign-in-core/pages/islands/approvals-island';
import {
	card,
	cardButton,
	cardStatus,
	chooseFilter,
	click,
	organizationId,
	providerApprovalView,
	shownStatus,
	standInCentral,
	type ScriptedReply,
	type SentCall,
	type StandInCentral,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import { browserLocalStorage } from '#sign-in-core/pages/islands/live-compose-nudge';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';
import {
	admissionApproval,
	approvedAdmission,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

const research = { organizationId, organizationName: 'Research', role: 'owner' as const };

/** `/approvals` as the server bootstraps it, with or without the enrolled-passkey fact. */
function approvalsNavigation(hasEnrolledPasskey: boolean | undefined): SignedInNavigationState {
	return {
		page: '/approvals',
		destinations: ['/approvals'],
		activeOrganization: research,
		choices: [research],
		showOrganizationAdmin: false,
		...(hasEnrolledPasskey === undefined ? {} : { hasEnrolledPasskey }),
	};
}

/** Lists one admission; its first decision asks for a second factor, the retry decides it. */
function stepUpThenDecided(sent: SentCall & { readonly link: number }): ScriptedReply {
	if (sent.body['operation'] === 'listMyMachineSessionApprovals')
		return { kind: 'answer', body: { result: 'page', approvals: [admissionApproval], next: null } };
	return {
		kind: 'answer',
		body:
			sent.link === 1
				? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
				: { result: 'decided', approval: approvedAdmission },
	};
}

function decisionLinks(central: StandInCentral): readonly number[] {
	return central.sessionCalls
		.filter(({ body }) => body['operation'] === 'decideSessionApproval')
		.map(({ link }) => link);
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.spyOn(Date, 'now').mockReturnValue(Date.parse(admissionApproval.createdAt));
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await React.act(async () => {
		root?.unmount();
	});
	root = null;
	host?.remove();
	host = null;
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** The real `/approvals` island composition, with the factors the island would choose. */
async function renderApprovalsIsland(props: {
	readonly remainingMs?: number;
	readonly anchorMs?: number;
	readonly central: StandInCentral;
	readonly hasEnrolledPasskey: boolean | undefined;
	readonly webAuthnAvailable: boolean;
}): Promise<void> {
	const navigation = {
		...approvalsNavigation(props.hasEnrolledPasskey),
		...(props.remainingMs === undefined ? {} : { approvalStepUpRemainingMs: props.remainingMs }),
	};
	await React.act(async () => {
		root?.render(
			React.createElement(SignedInApprovals, {
				...(props.anchorMs === undefined ? {} : { initialStepUpAnchorMs: props.anchorMs }),
				navigation,
				personLink: props.central.ports,
				sessionApprovalFactors: approvalsSessionFactors(navigation, props.webAuthnAvailable),
			}),
		);
	});
	await vi.waitFor(() => {
		expect(card(admissionApproval.approvalId)).not.toBeNull();
	});
}

it.each([
	{ hasEnrolledPasskey: false, webAuthnAvailable: true, offersPasskey: false },
	{ hasEnrolledPasskey: undefined, webAuthnAvailable: true, offersPasskey: false },
	{ hasEnrolledPasskey: true, webAuthnAvailable: false, offersPasskey: false },
	{ hasEnrolledPasskey: true, webAuthnAvailable: true, offersPasskey: true },
] as const)(
	'offers the passkey ($offersPasskey) only with an enrolled passkey ($hasEnrolledPasskey) and WebAuthn ($webAuthnAvailable)',
	({ hasEnrolledPasskey, webAuthnAvailable, offersPasskey }) => {
		// Act
		const factors = approvalsSessionFactors(
			approvalsNavigation(hasEnrolledPasskey),
			webAuthnAvailable,
		);

		// Assert
		expect(factors.confirmPasskey).toBe(offersPasskey ? confirmBrowserPasskey : undefined);
		expect(typeof factors.verifySecondFactor).toBe('function');
	},
);

it('for a person with no enrolled passkey, one press opens the step-up dialog on the app code with no passkey error or switch', async () => {
	// Arrange
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	await renderApprovalsIsland({ central, hasEnrolledPasskey: false, webAuthnAvailable: true });
	const { approvalId } = admissionApproval;
	// No arming button: the decision is one press.
	expect(card(approvalId)?.querySelector('[data-sb-confirm-phase]')).toBeNull();

	// Act
	await click(cardButton(approvalId, 'Approve admission'));
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});

	// Assert
	expect(decisionLinks(central)).toEqual([1]);
	expect(cardButton(approvalId, 'Confirm with passkey')).toBeUndefined();
	expect(document.querySelector('[data-sb-step-up-dialog]')).not.toBeNull();
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-error')).toBeNull();
	expect(document.getElementById('step-up-passkey')).toBeNull();
	expect(document.querySelector('[data-sb-step-up-switch="passkey"]')).toBeNull();
});

it.each([undefined, 120_000])(
	'arms Confirm with passkey without a request anchor even with %s ms remaining',
	async (remainingMs) => {
		// Arrange
		const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
		await renderApprovalsIsland({
			central,
			hasEnrolledPasskey: true,
			webAuthnAvailable: true,
			...(remainingMs === undefined ? {} : { remainingMs }),
		});
		const { approvalId } = admissionApproval;
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

		// Act
		await click(cardButton(approvalId, 'Approve admission'));

		// Assert: arming first, then the armed passkey label; no decision is sent and no dialog opens.
		expect(
			cardButton(approvalId, 'Confirm with passkey')?.getAttribute('data-sb-confirm-phase'),
		).toBe('arming');
		await React.act(async () => {
			vi.advanceTimersByTime(180);
		});
		expect(
			cardButton(approvalId, 'Confirm with passkey')?.getAttribute('data-sb-confirm-phase'),
		).toBe('armed');
		expect(decisionLinks(central)).toEqual([]);
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
	},
);

it('treats a stub localStorage as unavailable for drafts and placement', () => {
	vi.stubGlobal('localStorage', {});
	expect(browserLocalStorage()).toBeNull();
	expect(browserAgentSurfaceStorage()).toBeNull();
});

it('switches between the stack and the selected card and saves pane widths for this organization', async () => {
	if (browserLocalStorage() === null) {
		const items = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string): string | null => items.get(key) ?? null,
			setItem: (key: string, value: string): void => {
				items.set(key, value);
			},
			removeItem: (key: string): void => {
				items.delete(key);
			},
		});
	}
	const storage = browserLocalStorage();
	if (!storage) throw new Error('The layout test requires working browser storage');
	const store = createWorkbenchLayoutStore({ storage, organizationId });
	store.save({ listPct: 25, inspectorPct: 24 });
	try {
		const central = standInCentral({
			views: [providerApprovalView],
			sessionApproval: stepUpThenDecided,
		});
		await renderApprovalsIsland({ central, hasEnrolledPasskey: false, webAuthnAvailable: true });
		const switcher = document.querySelector(
			'[data-sb-topbar-title-slot] [role="tablist"][aria-label="Approvals view"]',
		);
		expect(switcher?.textContent).toBe('View allSingle card');
		const [all, single] = switcher?.querySelectorAll<HTMLButtonElement>('button[role="tab"]') ?? [];
		expect(single?.textContent).toBe('Single card');
		expect(document.querySelector('[data-sb-topbar-right]')?.textContent).toContain('Refresh');
		expect(
			document.querySelector('[data-sb-workbench-grid]')?.getAttribute('data-wb-list-pct'),
		).toBe('25');
		await React.act(async () => {
			document
				.querySelector('[aria-label="Resize Queue pane"]')
				?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		});
		expect(store.load()).toEqual({ listPct: 27, inspectorPct: 24 });
		await click(
			document.querySelector<HTMLButtonElement>(
				`[data-approval-row="${admissionApproval.approvalId}"]`,
			) ?? undefined,
		);
		await click(single);
		expect(single?.getAttribute('aria-selected')).toBe('true');
		expect(card(admissionApproval.approvalId)).not.toBeNull();
		expect(card(providerApprovalView.requestId)).toBeNull();
		await click(all);
		expect(all?.getAttribute('aria-selected')).toBe('true');
		expect(card(providerApprovalView.requestId)).not.toBeNull();
	} finally {
		store.clear();
	}
});

it('moves an untouched session out of Waiting at its deadline without a Central frame', async () => {
	const { approvalId, expiresAt } = admissionApproval;
	let now = Date.parse(expiresAt) - 30_000;
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	await renderApprovalsIsland({ central, hasEnrolledPasskey: false, webAuthnAvailable: true });
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	const queueRow = `[data-approval-row="${approvalId}"]`;
	expect(document.querySelector(queueRow)).not.toBeNull();
	expect(shownStatus()).toBe('Waiting 1');
	expect(cardStatus(approvalId)).toBe('waiting');
	expect(cardButton(approvalId, 'Approve admission')?.disabled).toBe(false);
	expect(cardButton(approvalId, 'Decline')?.disabled).toBe(false);
	const calls = (): readonly number[] => [
		central.calls.length,
		central.sessionCalls.length,
		central.portalCalls.length,
		central.workspaceCalls.length,
	];
	const before = calls();
	await React.act(async () => {
		now += 30_000;
		vi.advanceTimersByTime(30_000);
		await vi.dynamicImportSettled();
	});
	expect(shownStatus()).toBe('Waiting 0');
	expect(document.querySelector(queueRow)).toBeNull();
	expect(calls()).toEqual(before);
	await chooseFilter('Status', 'All');
	await vi.waitFor(() => expect(shownStatus()).toBe('All 1'));
	expect(cardStatus(approvalId)).toBe('expired');
	expect(cardButton(approvalId, 'Approve admission')).toBeUndefined();
	expect(cardButton(approvalId, 'Decline')).toBeUndefined();
	expect(decisionLinks(central)).toEqual([]);
});

it('uses fresh confirmation copy and refreshes it immediately when a suspended tab becomes visible', async () => {
	let now = Date.parse(admissionApproval.createdAt);
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
	const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	await renderApprovalsIsland({
		central,
		hasEnrolledPasskey: true,
		webAuthnAvailable: true,
		remainingMs: 120_000,
		anchorMs: now,
	});
	await click(cardButton(admissionApproval.approvalId, 'Approve admission'));
	await React.act(async () => {
		vi.advanceTimersByTime(180);
	});
	expect(cardButton(admissionApproval.approvalId, 'Confirm')).toBeDefined();
	now += 120_000;
	await React.act(async () => document.dispatchEvent(new Event('visibilitychange')));
	expect(cardButton(admissionApproval.approvalId, 'Confirm')).toBeDefined();
	visibility.mockReturnValue('visible');
	await React.act(async () => document.dispatchEvent(new Event('visibilitychange')));
	expect(cardButton(admissionApproval.approvalId, 'Confirm with passkey')).toBeDefined();
	expect(decisionLinks(central)).toEqual([]);
});
