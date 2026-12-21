import { expect, it, vi } from 'vitest';

import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	secondFactorRequired,
	workspace,
} from './organization-admin-test-harness';
import {
	consumePendingStepUp,
	digestStepUpPayload,
	pendingStepUpKey,
	pendingStepUpSchema,
	type StepUpHandoffPorts,
} from './pending-step-up-handoff';
import { createPersonLinkStore } from './person-link-store';

const now = 2_208_988_800_000;
const anotherId = '019a3dce-2000-7000-8000-0000000000f2';
const original = {
	call: 'createOrganizationWorkspace',
	body: { operationId: firstOperationId, name: 'Private workspace draft', description: '' },
} as const;
function handoffFixture(): {
	readonly values: Map<string, string>;
	readonly advanceTime: (elapsed: number) => void;
	readonly ports: StepUpHandoffPorts;
	readonly navigate: ReturnType<typeof vi.fn>;
} {
	let currentTime = now;
	const values = new Map<string, string>();
	const navigate = vi.fn();
	return {
		values,
		advanceTime: (elapsed) => {
			currentTime += elapsed;
		},
		navigate,
		ports: {
			storage: {
				getItem: (key) => values.get(key) ?? null,
				setItem: (key, value) => {
					values.set(key, value);
				},
				removeItem: (key) => {
					values.delete(key);
				},
			},
			now: () => currentTime,
			returnTo: () => '/organization-admin',
			navigate,
			digest: (payload) => digestStepUpPayload(payload, crypto.subtle),
		},
	};
}

it('carries only non-secret metadata across a full store replacement and sends the retained ID only on explicit matching retry', async () => {
	const handoff = handoffFixture();
	const challenged = scriptedCentral({
		reply: () => ({ kind: 'answer', body: secondFactorRequired }),
	});
	const first = createPersonLinkStore({
		organizationId,
		ports: challenged.ports,
		stepUpHandoff: handoff.ports,
	});
	const confirm = vi.fn(async () => true);
	expect(await first.call(original, confirm)).toEqual({ kind: 'not-confirmed' });
	expect(confirm).not.toHaveBeenCalled();
	expect(challenged.sent).toHaveLength(1);
	expect(handoff.navigate).toHaveBeenCalledExactlyOnceWith(
		'/auth/step-up?returnTo=%2Forganization-admin',
	);
	const stored = pendingStepUpSchema.parse(
		JSON.parse(handoff.values.get(pendingStepUpKey(organizationId)) ?? 'null'),
	);
	expect(stored).toEqual({
		call: original.call,
		operationId: firstOperationId,
		payloadDigest: expect.stringMatching(/^[a-f0-9]{128}$/u),
		actionLabel: original.call,
		returnTo: '/organization-admin',
		expiresAt: now + 300_000,
	});
	expect(pendingStepUpSchema.safeParse({ ...stored, payloadDigest: 'a'.repeat(64) }).success).toBe(
		false,
	);
	expect(JSON.stringify(stored)).not.toContain('Private workspace draft');
	first.close();
	let retryCount = 0;
	const resumed = scriptedCentral({
		reply: () =>
			++retryCount === 1
				? { kind: 'close', code: 4104 }
				: {
						kind: 'answer',
						body: {
							result: 'created',
							workspace: workspace(firstOperationId, 'Private workspace draft'),
						},
					},
	});
	const second = createPersonLinkStore({
		organizationId,
		ports: resumed.ports,
		stepUpHandoff: handoff.ports,
	});
	expect(handoff.values.size).toBe(0);
	expect(resumed.sent).toEqual([]);
	await second.call(
		{ call: original.call, body: { ...original.body, operationId: anotherId } },
		confirm,
	);
	expect(resumed.sent).toHaveLength(1);
	expect(resumed.sent[0]?.body['operationId']).toBe(firstOperationId);
	handoff.advanceTime(300_001);
	await second.call(
		{ call: original.call, body: { ...original.body, operationId: anotherId } },
		confirm,
	);
	expect(resumed.sent).toHaveLength(2);
	expect(resumed.sent[1]?.body['operationId']).toBe(firstOperationId);
	second.close();
});

it('discards expired, malformed and explicitly cleared metadata without restoring a write', () => {
	const handoff = handoffFixture();
	const key = pendingStepUpKey(organizationId);
	for (const raw of [
		'not-json',
		JSON.stringify({
			call: original.call,
			operationId: firstOperationId,
			payloadDigest: 'a'.repeat(128),
			actionLabel: original.call,
			returnTo: '/organization-admin',
			expiresAt: now,
		}),
	]) {
		handoff.values.set(key, raw);
		expect(consumePendingStepUp(organizationId, handoff.ports)).toBeNull();
		expect(handoff.values.has(key)).toBe(false);
	}
	handoff.values.set(
		key,
		JSON.stringify({
			call: original.call,
			operationId: firstOperationId,
			payloadDigest: 'a'.repeat(128),
			actionLabel: original.call,
			returnTo: '/organization-admin',
			expiresAt: now + 300_000,
		}),
	);
	const central = scriptedCentral({
		reply: () => ({ kind: 'answer', body: secondFactorRequired }),
	});
	const store = createPersonLinkStore({
		organizationId,
		ports: central.ports,
		stepUpHandoff: handoff.ports,
	});
	store.clearPendingStepUp();
	store.close();
	expect(handoff.values.has(key)).toBe(false);
	expect(central.sent).toEqual([]);
});
