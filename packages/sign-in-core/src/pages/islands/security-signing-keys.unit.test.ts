// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { OrganizationTicketSigningKeysRefusal } from '#sign-in-core/person-link/organization-ticket-signing-keys-wire';

import {
	scriptedCentral,
	organizationId,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import * as passkeyStepUp from './passkey-step-up';
import type { PasskeyStepUpOutcome } from './passkey-step-up';
import { createPersonLinkStore } from './person-link-store';
import SecuritySigningKeys, { createSigningKeyController } from './security-signing-keys';
import {
	signingKeySummary,
	formatSigningKeyRefusal,
	formatPasskeyOutcomeForSigningKeys,
	type ListedSigningKeys,
} from './security-signing-keys-adapter';

const kid = 'short-id';
const key = {
	kid,
	algorithm: 'ML-DSA-65',
	lifecycle: 'staged',
	lifecycleGeneration: 0,
	stagedAtMs: 1000,
	earliestActivateAtMs: 3000,
	activatedAtMs: null,
	gracedAtMs: null,
	lastIssuedExpiresAtMs: null,
	earliestRetireAtMs: null,
	retiredAtMs: null,
	revokedAtMs: null,
} as const;
const list: ListedSigningKeys = {
	result: 'listed',
	nowMs: 1000,
	stageIntervalMs: 2000,
	retireSkewMs: 0,
	keys: [key],
};
const fresh = { kind: 'freshPasskeyRequired', withinSeconds: 47 } as const;
const activate = { operation: 'activate', kid } as const;
const success = {
	result: 'activated',
	key: { ...key, lifecycle: 'active' },
	gracedPreviousKid: null,
};
function controllerFor(central: ScriptedCentral): {
	readonly store: ReturnType<typeof createPersonLinkStore>;
	readonly controller: ReturnType<typeof createSigningKeyController>;
	readonly stop: () => void;
	readonly confirm: ReturnType<typeof vi.fn<() => Promise<PasskeyStepUpOutcome>>>;
	readonly ticks: ReadonlySet<() => void>;
	readonly advance: (elapsed: number) => void;
} {
	const store = createPersonLinkStore({
		organizationId,
		ports: central.ports,
	});
	let clock = 700000;
	const ticks = new Set<() => void>();
	const confirm = vi.fn(async (): Promise<PasskeyStepUpOutcome> => ({ kind: 'confirmed' }));
	const controller = createSigningKeyController({
		store,
		organizationName: 'Research',
		nextId: central.ports.nextId,
		clockNow: () => clock,
		confirm,
		subscribeSeconds: (tick) => {
			ticks.add(tick);
			return (): void => {
				ticks.delete(tick);
			};
		},
	});
	const stop = controller.subscribe(() => {});
	return {
		store,
		controller,
		stop,
		confirm,
		ticks,
		advance: (ms: number): void => {
			clock += ms;
			for (const tick of ticks) tick();
		},
	};
}
function centralWithRefusal(): ScriptedCentral {
	return scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body: body['operation'] === 'list' ? list : { result: 'refused', reason: fresh },
		}),
	});
}

it('forces a passkey and new socket on every confirmation, retaining only unsettled IDs', async () => {
	let writes = 0;
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body['operation'] === 'list'
					? list
					: ++writes === 1
						? { result: 'refused', reason: fresh }
						: success,
		}),
	});
	const { controller, confirm, stop } = controllerFor(central);
	await controller.refresh();
	await controller.act(activate);
	expect(controller.getSnapshot().operation).toMatchObject({
		kind: 'failed',
		message: expect.stringContaining('47 seconds'),
	});
	await controller.act(activate);
	await controller.act(activate);
	expect(confirm).toHaveBeenCalledTimes(3);
	expect(central.verified).toEqual([]);
	const sent = central.sent.filter((entry) => entry.body['operation'] === 'activate');
	expect(sent.map((entry) => entry.link)).toEqual([2, 3, 4]);
	expect(sent[1]?.body).toEqual(sent[0]?.body);
	expect(sent[2]?.body['operationId']).not.toBe(sent[0]?.body['operationId']);
	expect(controller.getSnapshot().operation.kind).toBe('succeeded');
	stop();
});
it.each([
	{ kind: 'cancelled' },
	{ kind: 'no-passkey' },
	{ kind: 'failed', message: 'or use a code' },
] as const)('does not write or offer fallback on $kind', async (outcome) => {
	const central = centralWithRefusal();
	const { controller, confirm, stop } = controllerFor(central);
	confirm.mockResolvedValue(outcome);
	await controller.act(activate);
	expect(central.sent.filter((entry) => entry.body['operation'] !== 'list')).toEqual([]);
	expect(controller.getSnapshot().operation).toEqual({
		kind: 'failed',
		message: formatPasskeyOutcomeForSigningKeys(outcome),
		...(outcome.kind === 'no-passkey' ? { remedy: 'add-passkey' } : {}),
	});
	expect(JSON.stringify(controller.getSnapshot())).not.toContain('or use a code');
	stop();
});
it('uses the server clock and refreshes once per crossed boundary, including after remount', async () => {
	let nowMs = 1000;
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: {
				...list,
				nowMs,
				keys: [key, { ...key, kid: 'older', lifecycle: 'grace', earliestRetireAtMs: 4000 }],
			},
		}),
	});
	const driver = controllerFor(central);
	const { controller, advance, ticks } = driver;
	await controller.refresh();
	expect(central.sent).toHaveLength(1);
	expect(controller.getSnapshot().view).toMatchObject({
		summary: { keys: [{ stageRemainingLabel: '2s' }, { graceRemainingLabel: '3s' }] },
	});
	advance(1000);
	expect(controller.getSnapshot().view).toMatchObject({
		summary: { keys: [{ stageRemainingLabel: '1s' }, { graceRemainingLabel: '2s' }] },
	});
	nowMs = 3000;
	const automatic = vi.spyOn(driver.store.link, 'sendOnce');
	advance(1000);
	advance(0);
	expect(automatic).toHaveBeenCalledTimes(1);
	await controller.refresh();
	expect(central.sent).toHaveLength(2);
	expect(controller.getSnapshot().view).toMatchObject({
		summary: { keys: [{ stageReady: true }, { retireReady: false }] },
	});
	driver.stop();
	expect(ticks.size).toBe(0);
	advance(3000);
	expect(central.sent).toHaveLength(2);
	const stop = controller.subscribe(() => {});
	await controller.refresh();
	expect(central.sent).toHaveLength(3);
	expect(ticks.size).toBe(1);
	nowMs = 4000;
	automatic.mockClear();
	advance(1000);
	expect(automatic).toHaveBeenCalledTimes(1);
	await controller.refresh();
	expect(central.sent).toHaveLength(4);
	expect(ticks.size).toBe(0);
	expect(controller.getSnapshot().view).toMatchObject({
		summary: { keys: [{ stageReady: true }, { retireReady: true }] },
	});
	stop();
});
it('translates all refusal kinds and keeps custody reasons out of copy', () => {
	const reasons: OrganizationTicketSigningKeysRefusal[] = [
		fresh,
		{ kind: 'notPermitted' },
		{ kind: 'operationConflict' },
		{ kind: 'stagedKeyAlreadyExists', kid },
		{ kind: 'keyNotFound', kid },
		{ kind: 'stageIntervalNotElapsed', kid, earliestActivateAtMs: 123 },
		{ kind: 'retireWindowNotElapsed', kid, earliestRetireAtMs: 456 },
		{ kind: 'invalidTransition', kid, currentLifecycle: 'grace' },
	];
	for (const reason of [
		'kekUnavailable',
		'staleKekWriter',
		'ledgerUnavailable',
		'cryptoFailure',
	] as const) {
		expect(formatSigningKeyRefusal({ kind: 'keyCustodyUnavailable', reason })).toBe(
			'Signing key custody is temporarily unavailable. Try again shortly.',
		);
	}
	for (const reason of reasons.filter((item) =>
		['invalidTransition', 'operationConflict', 'keyNotFound'].includes(item.kind),
	))
		expect(formatSigningKeyRefusal(reason)).toBe(
			"This key's state changed in another session. Refresh to see the latest status.",
		);
	expect(formatSigningKeyRefusal(fresh)).toBe(
		'Passkey confirmation expired. Tap the action again and confirm within 47 seconds.',
	);
	for (const reason of reasons)
		expect(formatSigningKeyRefusal(reason)).not.toMatch(/interval|use a code/iu);
});

it.each([
	[{ operation: 'stage' }, 'staged'],
	[activate, 'activated'],
	[{ operation: 'retire', kid }, 'retired'],
	[{ operation: 'revoke', kid }, 'revoked'],
] as const)('sends %o only after the passkey, then reloads the list', async (action, result) => {
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body['operation'] === 'list' ? list : result === 'activated' ? success : { result, key },
		}),
	});
	const { controller, confirm, stop } = controllerFor(central);
	await controller.refresh();
	const pending = Promise.withResolvers<PasskeyStepUpOutcome>();
	confirm.mockReturnValue(pending.promise);
	const completion = controller.act(action);
	expect(central.sent).toHaveLength(1);
	expect(central.linksClosed).toEqual([]);
	pending.resolve({ kind: 'confirmed' });
	await completion;
	expect(central.sent.map((entry) => entry.body['operation'])).toEqual([
		'list',
		action.operation,
		'list',
	]);
	expect(central.sent[1]).toMatchObject({ link: 2, body: action });
	expect(controller.getSnapshot().operation.kind).toBe('succeeded');
	stop();
});

it('publishes refresh progress independently of passkey confirmation', async () => {
	const { controller, confirm, stop } = controllerFor(centralWithRefusal());
	try {
		expect(controller.getSnapshot().refreshing).toBe(true);
		await controller.refresh();
		expect(controller.getSnapshot().refreshing).toBe(false);
		const reading = controller.refresh();
		expect(controller.getSnapshot().refreshing).toBe(true);
		await reading;
		const pending = Promise.withResolvers<PasskeyStepUpOutcome>();
		confirm.mockReturnValue(pending.promise);
		const acting = controller.act(activate);
		expect(controller.getSnapshot()).toMatchObject({
			refreshing: false,
			operation: { kind: 'activating' },
		});
		pending.resolve({ kind: 'cancelled' });
		await acting;
	} finally {
		stop();
	}
});

it.each(['list', 'stage'])(
	'removes all actions and never suggests a passkey when demoted during %s',
	async (denied) => {
		const central = scriptedCentral({
			reply: ({ body }) => ({
				kind: 'answer',
				body:
					body['operation'] === denied
						? { result: 'refused', reason: { kind: 'notPermitted' } }
						: { ...list, keys: [] },
			}),
		});
		const { controller, stop } = controllerFor(central);
		try {
			await controller.refresh();
			if (denied === 'stage') await controller.act({ operation: 'stage' });
			expect(controller.getSnapshot().view).toEqual({
				kind: 'forbidden',
				message: 'Only organization owners can manage signing keys.',
			});
			await controller.act(activate);
			expect(central.sent.some((entry) => entry.body['operation'] === 'activate')).toBe(false);
		} finally {
			stop();
		}
	},
);

it('shows zero rescue or mutation controls on demotion, even for an unenrolled owner', async () => {
	const pending = Promise.withResolvers<void>();
	const central = scriptedCentral({
		repliesHeld: pending.promise,
		reply: () => ({
			kind: 'answer',
			body: { result: 'refused', reason: { kind: 'notPermitted' } },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const host = document.createElement('div');
	const slot = document.createElement('div');
	const root = createRoot(host);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		await act(async () =>
			root.render(
				createElement(SecuritySigningKeys, {
					store,
					organizationName: 'Research',
					enrolled: false,
					refreshSlot: slot,
					phoneRefreshSlot: null,
					onOpenPasskeySetup: vi.fn(),
				}),
			),
		);
		expect(slot.querySelector('button:disabled[aria-busy="true"] .animate-spin')).not.toBeNull();
		await act(async () => pending.resolve());
		expect(host.textContent).toContain('Only organization owners can manage signing keys.');
		expect(host.textContent).not.toContain('Open Personal tab');
		expect(host.querySelector('button')).toBeNull();
		expect(slot.querySelector('button')).toBeNull();
	} finally {
		await act(async () => root.unmount());
		store.close();
		vi.unstubAllGlobals();
	}
});

const stagedWaiting = { ...key, earliestActivateAtMs: 601000 };
const stagedReady = { ...key, earliestActivateAtMs: 1000 };
const currentKey = { ...key, kid: 'current-key', lifecycle: 'active', activatedAtMs: 900 } as const;
const previousKey = {
	...currentKey,
	kid: 'previous-key',
	lifecycle: 'grace',
	earliestRetireAtMs: 601000,
} as const;
const pastKey = { ...previousKey, kid: 'past-key', lifecycle: 'revoked' } as const;
const cases: readonly {
	readonly keys: ListedSigningKeys['keys'];
	readonly status: string;
	readonly action: string;
}[] = [
	{ keys: [], status: 'No active signing key yet', action: 'Create first key' },
	{ keys: [stagedWaiting], status: 'Setup in progress · Step 2 of 3', action: 'Cancel staged key' },
	{ keys: [stagedReady], status: 'Setup ready · Step 3 of 3', action: 'Activate key' },
	{ keys: [currentKey], status: 'Active and healthy', action: 'Rotate key' },
	{
		keys: [currentKey, stagedWaiting],
		status: 'Rotation in progress · Step 2 of 3',
		action: 'Revoke active key',
	},
	{
		keys: [currentKey, stagedReady],
		status: 'Rotation in progress · Step 3 of 3',
		action: 'Activate key',
	},
	{
		keys: [previousKey, currentKey],
		status: 'Phasing out',
		action: 'Revoke immediately',
	},
	{
		keys: [stagedWaiting, previousKey],
		status: 'Phasing out',
		action: 'Cancel staged key',
	},
	{
		keys: [previousKey, pastKey],
		status: 'No active signing key — previous key phasing out',
		action: 'Create new key',
	},
	{
		keys: [{ ...previousKey, earliestRetireAtMs: null }],
		status: 'Safe to retire now.',
		action: 'Retire previous key',
	},
	{
		keys: [pastKey],
		status: 'No active signing key — workspace access is paused',
		action: 'Create new key',
	},
	{
		keys: [{ ...pastKey, lifecycle: 'retired' }],
		status: 'Past keys (1)',
		action: 'Create new key',
	},
];
it.each(cases)(
	'presents $status with $action from the live controller',
	async ({ keys, status, action }) => {
		const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: { ...list, keys } }) });
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const host = document.createElement('div');
		const root = createRoot(host);
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		try {
			await act(async () =>
				root.render(
					createElement(SecuritySigningKeys, {
						store,
						organizationName: 'Research',
						enrolled: true,
						refreshSlot: null,
						phoneRefreshSlot: null,
						onOpenPasskeySetup: vi.fn(),
					}),
				),
			);
			expect(host.textContent).toContain(status);
			expect(host.textContent).not.toContain('Signing material stays');
			const buttons = Array.from(host.querySelectorAll('button'), (button) => button.textContent);
			expect(buttons).toContain(action);
			if (keys.includes(stagedWaiting)) {
				expect(host.textContent).toContain(
					'Connected machines and services fetch this public key before switchover so workspace access does not fail.',
				);
				expect(buttons).not.toContain('Rotate key');
				expect(buttons).not.toContain('Create first key');
				if (keys.length === 1)
					expect(buttons.some((label) => label.startsWith('Revoke'))).toBe(false);
			}
		} finally {
			await act(async () => root.unmount());
			store.close();
			vi.unstubAllGlobals();
		}
	},
);

it('cancels the waiting key through retire only and locks both refresh buttons during the check', async () => {
	const check = Promise.withResolvers<PasskeyStepUpOutcome>();
	const confirm = vi.spyOn(passkeyStepUp, 'confirmWithPasskey').mockReturnValue(check.promise);
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body['operation'] === 'list'
					? { ...list, keys: [stagedWaiting] }
					: {
							result: 'retired',
							key: { ...stagedWaiting, lifecycle: 'retired', retiredAtMs: 2500 },
						},
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const host = document.body.appendChild(document.createElement('div'));
	const slots = [document.createElement('div'), document.createElement('div')] as const;
	const root = createRoot(host);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	async function press(label: string): Promise<void> {
		const button = Array.from(host.querySelectorAll('button')).find(
			(item) => item.textContent === label && !item.closest('[inert]'),
		);
		if (!button) throw new Error('Missing ' + label);
		await act(async () => button.click());
	}
	try {
		await act(async () =>
			root.render(
				createElement(SecuritySigningKeys, {
					store,
					organizationName: 'Research',
					enrolled: true,
					refreshSlot: slots[0],
					phoneRefreshSlot: slots[1],
					onOpenPasskeySetup: vi.fn(),
				}),
			),
		);
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		await press('Cancel staged key');
		await press('Confirm cancel staged key');
		const armed = host.querySelector('[data-sb-confirm-phase="arming"]');
		if (!(armed instanceof HTMLButtonElement)) throw new Error('Missing silent arm');
		await act(async () => {
			armed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			armed.click();
		});
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		expect(confirm).not.toHaveBeenCalled();
		await act(async () => {
			vi.advanceTimersByTime(180);
		});
		await press('Confirm cancel staged key');
		expect(confirm).not.toHaveBeenCalled();
		const submit = Array.from(
			document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
		).find((button) => button.textContent === 'Cancel staged key');
		if (!submit) throw new Error('Missing cancellation consent');
		await act(async () => submit.click());
		expect(confirm).not.toHaveBeenCalled();
		await act(async () => {
			vi.advanceTimersByTime(150);
		});
		await act(async () => submit.click());
		expect(confirm).toHaveBeenCalledOnce();
		for (const slot of slots) {
			expect(slot.querySelector('button')?.disabled).toBe(true);
			expect(slot.querySelector('.animate-spin')).toBeNull();
		}
		await act(async () => check.resolve({ kind: 'confirmed' }));
		expect(central.sent.map((entry) => entry.body['operation'])).toEqual([
			'list',
			'retire',
			'list',
		]);
		expect(central.sent[1]?.body['kid']).toBe(kid);
		for (const slot of slots) expect(slot.querySelector('button')?.disabled).toBe(false);
	} finally {
		vi.useRealTimers();
		await act(async () => root.unmount());
		host.remove();
		store.close();
		confirm.mockRestore();
		vi.unstubAllGlobals();
	}
});

it('recovers an unavailable list and offers Personal if a previously enrolled passkey is gone', async () => {
	let offline = true;
	const central = scriptedCentral({
		reply: () =>
			offline ? { kind: 'close', code: 1006 } : { kind: 'answer', body: { ...list, keys: [] } },
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const host = document.createElement('div');
	const root = createRoot(host);
	const setup = vi.fn();
	const confirm = vi
		.spyOn(passkeyStepUp, 'confirmWithPasskey')
		.mockResolvedValue({ kind: 'no-passkey' });
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	async function press(label: string): Promise<void> {
		const button = Array.from(host.querySelectorAll('button')).find(
			(item) => item.textContent === label,
		);
		if (!button) throw new Error('Missing ' + label);
		await act(async () => button.click());
	}
	try {
		await act(async () =>
			root.render(
				createElement(SecuritySigningKeys, {
					store,
					organizationName: 'Research',
					enrolled: true,
					refreshSlot: null,
					phoneRefreshSlot: null,
					onOpenPasskeySetup: setup,
				}),
			),
		);
		expect(host.textContent).toContain(
			'Signing keys are temporarily unavailable. Check your connection and try again.',
		);
		offline = false;
		await press('Retry');
		await press('Create first key');
		expect(host.textContent).toContain(
			'Add a passkey in Personal to manage organization signing keys.',
		);
		await press('Open Personal tab');
		expect(setup).toHaveBeenCalledOnce();
		expect(central.sent.map((entry) => entry.body['operation'])).toEqual(['list', 'list']);
	} finally {
		await act(async () => root.unmount());
		store.close();
		confirm.mockRestore();
		vi.unstubAllGlobals();
	}
});

it('renders technical dates in local time and leaves absent events empty', () => {
	const summary = signingKeySummary(list, { label: 'Research', identifier: 'org' }, 1000);
	const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });
	expect(summary.keys[0]).toMatchObject({
		stagedAtLabel: dates.format(1000),
		stageReadyAtLabel: dates.format(3000),
		activatedAtLabel: null,
		revokedAtLabel: null,
	});
});
