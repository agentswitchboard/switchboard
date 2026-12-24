import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import type { MachineHandoffPublicKeyWire } from '#sign-in-core/person-link/person-link-calls';

export type HandoffKeyPinStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const pinSchema = z.strictObject({
	kid: z.string().min(1),
	mlDsa65PublicKeyB64: z.string().min(1),
	pinnedAtMs: z.int().nonnegative(),
});
type PinnedKeyRecord = z.infer<typeof pinSchema>;
const tabPins = new Map<string, PinnedKeyRecord>();

export type MachineHandoffKeyPinState =
	| {
			readonly kind: 'pinned';
			readonly key: MachineHandoffPublicKeyWire;
			readonly firstContact: boolean;
	  }
	| { readonly kind: 'missing' }
	| { readonly kind: 'keyChanged'; readonly previousKid: string; readonly observedKid: string };

export function clearInMemoryHandoffKeyPinsForTests(): void {
	tabPins.clear();
}

function matches(pin: PinnedKeyRecord, observed: MachineHandoffPublicKeyWire): boolean {
	return pin.kid === observed.kid && pin.mlDsa65PublicKeyB64 === observed.mlDsa65PublicKeyB64;
}

export function reconcileMachineHandoffKeyPin(input: {
	readonly storage: HandoffKeyPinStorage | null;
	readonly organizationId: string;
	readonly machineId: string;
	readonly enrollmentId: string;
	readonly observedKey: MachineHandoffPublicKeyWire | null;
	readonly nowMs: number;
}): MachineHandoffKeyPinState {
	const { storage, organizationId, machineId, enrollmentId, observedKey, nowMs } = input;
	if (!observedKey || observedKey.enrollmentId !== enrollmentId) return { kind: 'missing' };
	const name = `switchboard.handoff-key-pin.v1:${organizationId}:${machineId}:${enrollmentId}`;
	const memory = tabPins.get(name);
	const changed = (previousKid: string): MachineHandoffKeyPinState => ({
		kind: 'keyChanged',
		previousKid,
		observedKid: observedKey.kid,
	});
	if (memory && !matches(memory, observedKey)) return changed(memory.kid);
	let raw: string | null;
	try {
		raw = storage?.getItem(name) ?? null;
	} catch {
		// A failed read cannot establish first contact.
		return memory ? { kind: 'pinned', key: observedKey, firstContact: false } : { kind: 'missing' };
	}
	let prior = memory;
	if (raw !== null) {
		try {
			prior = pinSchema.parse(JSON.parse(raw));
		} catch {
			return changed(memory?.kid ?? 'Unreadable stored key');
		}
		tabPins.set(name, memory ?? prior);
		if (!matches(prior, observedKey)) return changed(prior.kid);
	}
	const record = prior ?? {
		kid: observedKey.kid,
		mlDsa65PublicKeyB64: observedKey.mlDsa65PublicKeyB64,
		pinnedAtMs: nowMs,
	};
	tabPins.set(name, record);
	if (storage && raw === null) {
		try {
			storage.setItem(name, JSON.stringify(record));
		} catch {
			/* The tab pin remains authoritative when storage is unavailable. */
		}
	}
	return { kind: 'pinned', key: observedKey, firstContact: prior === undefined };
}
