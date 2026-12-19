// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';

import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { OrganizationTicketSigningKeysRefusal } from '#sign-in-core/person-link/organization-ticket-signing-keys-wire';

import { signedInPersonLink } from './live-switchboard-shell';
import { renderOrganizationAdminIsland, signingKeyTabIds } from './organization-admin-island';
import { createSigningKeyController } from './organization-admin-signing-keys';
import {
	formatSigningKeyRefusal,
	formatPasskeyOutcomeForSigningKeys,
	type ListedSigningKeys,
} from './organization-admin-signing-keys-adapter';
import {
	scriptedCentral,
	firstOperationId,
	organizationId,
	type ScriptedCentral,
} from './organization-admin-test-harness';
import { readWorkspacesSubTab } from './organization-workspaces-tabs';
import type { PasskeyStepUpOutcome } from './passkey-step-up';
import {
	digestStepUpPayload,
	pendingStepUpKey,
	pendingStepUpSchema,
	type PendingStepUp,
	type StepUpHandoffPorts,
} from './pending-step-up-handoff';
import { createPersonLinkStore } from './person-link-store';
import { signedInAppStateSchema } from './sign-in-island-state';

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
const pendingKey = pendingStepUpKey(organizationId);
function handoff(personId: string | undefined): StepUpHandoffPorts {
	return {
		personId,
		storage: window.sessionStorage,
		returnTo: () => '/organization-admin',
		now: () => 1000,
		navigate: vi.fn(),
		digest: (payload) => digestStepUpPayload(payload, webcrypto.subtle),
	};
}
function controllerFor(
	central: ScriptedCentral,
	stepUpHandoff?: StepUpHandoffPorts,
): {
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
		...(stepUpHandoff ? { stepUpHandoff } : {}),
	});
	let clock = 700000;
	const ticks = new Set<() => void>();
	const confirm = vi.fn(async (): Promise<PasskeyStepUpOutcome> => ({ kind: 'confirmed' }));
	const controller = createSigningKeyController({
		store,
		organizationName: 'Research',
		splitOrigin: stepUpHandoff !== undefined,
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

it('admits the signing tab only for owners, including direct links', () => {
	expect(signingKeyTabIds(false)).toEqual([]);
	expect(readWorkspacesSubTab('?tab=signing-keys', signingKeyTabIds(false))).toBe('boards');
	expect(readWorkspacesSubTab('?tab=signing-keys', signingKeyTabIds(true))).toBe('signing-keys');
});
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
	});
	expect(JSON.stringify(controller.getSnapshot())).not.toContain('or use a code');
	stop();
});
async function redirect(): Promise<PendingStepUp> {
	sessionStorage.clear();
	const ports = handoff('owner-a');
	const central = centralWithRefusal();
	const first = controllerFor(central, ports);
	const request = vi.spyOn(first.store, 'requestStepUp');
	expect(first.store.link.connectionGeneration()).toBe(0);
	await first.controller.act(activate);
	expect(request).toHaveBeenCalledWith(
		expect.objectContaining({ generation: 1, returnTo: '/organization-admin?tab=signing-keys' }),
	);
	expect(ports.navigate).toHaveBeenCalledExactlyOnceWith(
		'/auth/step-up?returnTo=%2Forganization-admin%3Ftab%3Dsigning-keys&acr_values=urn%3Aswitchboard%3A2fa%3Apasskey&fresh=1',
	);
	expect(central.sent.map((entry) => entry.body)).toEqual([{ operation: 'list' }]);
	first.stop();
	first.store.close();
	const metadata = pendingStepUpSchema.parse(
		JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null'),
	);
	expect(metadata).toMatchObject({ personId: 'owner-a', freshStepUpRequested: true });
	return metadata;
}
it('consumes once without sending, restores only on explicit confirmation and awaits manual retry after refusal', async () => {
	const metadata = await redirect();
	const central = centralWithRefusal();
	central.ports.nextId();
	central.ports.nextId();
	const ports = handoff('owner-a');
	const second = controllerFor(central, ports);
	await second.controller.refresh();
	expect(sessionStorage.getItem(pendingKey)).toBeNull();
	expect(second.controller.getSnapshot().notice).toContain('Returning from passkey confirmation');
	expect(central.sent.map((entry) => entry.body)).toEqual([{ operation: 'list' }]);
	await second.controller.act(activate);
	expect(central.sent[1]?.body).toEqual({ ...activate, operationId: metadata.operationId });
	expect(second.controller.getSnapshot().notice).toBeNull();
	expect(ports.navigate).not.toHaveBeenCalled();
	await second.controller.act(activate);
	expect(ports.navigate).toHaveBeenCalledOnce();
	expect(
		pendingStepUpSchema.parse(JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null')).operationId,
	).toBe(metadata.operationId);
	expect(central.sent).toHaveLength(2);
	second.stop();
});
it.each([
	['owner-a', 'owner-b'],
	[undefined, 'owner-a'],
	['owner-a', undefined],
	['', 'owner-a'],
] as const)('discards a mismatched or absent binding (%s, %s)', async (stored, current) => {
	const metadata = await redirect();
	sessionStorage.setItem(pendingKey, JSON.stringify({ ...metadata, personId: stored }));
	const central = centralWithRefusal();
	const second = controllerFor(central, handoff(current));
	expect(sessionStorage.getItem(pendingKey)).toBeNull();
	expect(second.controller.getSnapshot().notice).toBeNull();
	await second.controller.act(activate);
	expect(central.sent.map((entry) => entry.body)).toEqual([{ operation: 'list' }]);
	if (!current) expect(sessionStorage.getItem(pendingKey)).toBeNull();
	second.stop();
});
it('requires a new handoff when the selected key changes', async () => {
	await redirect();
	const central = centralWithRefusal();
	const ports = handoff('owner-a');
	const second = controllerFor(central, ports);
	await second.controller.act({ ...activate, kid: 'another' });
	expect(ports.navigate).toHaveBeenCalledOnce();
	expect(central.sent.map((entry) => entry.body)).toEqual([{ operation: 'list' }]);
	second.stop();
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
	expect(new Set(reasons.map(formatSigningKeyRefusal)).size).toBe(8);
	for (const reason of reasons)
		expect(formatSigningKeyRefusal(reason)).not.toMatch(/interval|use a code/iu);
});

it.each(['member', 'owner'] as const)(
	'renders the direct link for a %s with only the permitted reads',
	async (role) => {
		const central = scriptedCentral({
			reply: ({ call }) => ({
				kind: 'answer',
				body: call === 'organizationTicketSigningKeys' ? list : { workspaces: [], next: null },
			}),
		});
		const open = vi
			.spyOn(signedInPersonLink, 'openPersonLink')
			.mockImplementation(central.ports.openPersonLink);
		const container = document.createElement('div');
		document.body.append(container);
		const root = createRoot(container);
		const organization = { organizationId, organizationName: 'Research', role };
		window.history.replaceState(null, '', '/organization-admin?tab=signing-keys');
		try {
			root.render(
				renderOrganizationAdminIsland(
					signedInAppStateSchema.parse({
						kind: 'signed-in-app',
						centralWebSocketOrigin: null,
						navigation: {
							page: '/organization-admin',
							activeOrganization: organization,
							choices: [organization],
							destinations: ['/me', '/approvals'],
							showOrganizationAdmin: role === 'owner',
							hasEnrolledPasskey: true,
						},
						initialRouteContext: { kind: 'organization-admin', operationId: firstOperationId },
					}),
				),
			);
			await vi.waitFor(() => expect(central.sent.length).toBeGreaterThan(0));
			const tabs = Array.from(container.querySelectorAll('[role="tab"]'), (tab) => tab.textContent);
			if (role === 'owner') {
				expect(tabs).toContain('Signing keys');
				expect(central.sent.map((entry) => entry.body)).toEqual([{ operation: 'list' }]);
				await vi.waitFor(() => expect(container.textContent).toContain(key.algorithm));
			} else {
				expect(tabs).not.toContain('Signing keys');
				expect(
					container.querySelector('[data-workspaces-tabs]')?.getAttribute('data-workspaces-tabs'),
				).toBe('boards');
				expect(central.sent.map((entry) => entry.call)).not.toContain(
					'organizationTicketSigningKeys',
				);
			}
		} finally {
			root.unmount();
			container.remove();
			open.mockRestore();
			window.history.replaceState(null, '', '/');
		}
	},
);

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
