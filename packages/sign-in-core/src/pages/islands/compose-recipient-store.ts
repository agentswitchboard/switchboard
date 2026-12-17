import {
	computeDraftTargetKey,
	type ComposeDraftEnumerableStorage,
	type ComposeDraftStorage,
	type ComposeDraftTarget,
} from '@agent-collaboration/switchboard-ui/compose-draft';
import type { NudgeRecipientLiveness } from '@agent-collaboration/switchboard-ui/markdown';
import { z } from 'zod';

/**
 * The nudge recipient's liveness as the page that opened the draft read it, kept beside the
 * organization's draft so a reload or top-level navigation restores the offline guard with the
 * draft: an offline recipient's restored draft still offers only Post on Board instead.
 */
const storedComposeRecipientSchema = z.strictObject({
	targetKey: z.string().min(1),
	recipientLiveness: z.enum(['active', 'idle', 'offline']),
});

export function composeRecipientStorageKey(personId: string, organizationId: string): string {
	return `switchboard:compose-recipient:v1:${personId}:${organizationId}`;
}

export function clearComposeRecipientKeysForPerson(
	storage: ComposeDraftEnumerableStorage,
	personId: string,
	knownOrganizationIds: readonly string[] = [],
): void {
	const prefix = composeRecipientStorageKey(personId, '');
	const keys = new Set(knownOrganizationIds.map((id) => composeRecipientStorageKey(personId, id)));
	try {
		const { length, key } = storage;
		if (length !== undefined && key !== undefined) {
			for (let index = 0; index < length; index += 1) {
				const storedKey = key.call(storage, index);
				if (storedKey?.startsWith(prefix)) keys.add(storedKey);
			}
		}
	} catch {
		// Known organizations can still be cleared when enumeration is denied.
	}
	for (const storedKey of keys) {
		try {
			storage.removeItem(storedKey);
		} catch {
			// One failed removal must not prevent attempts for other organizations.
		}
	}
}

export interface ComposeRecipientStore {
	/** The stored liveness when it was read for this very target; otherwise none. */
	readonly loadFor: (target: ComposeDraftTarget) => NudgeRecipientLiveness | undefined;
	/** Keeps the liveness for this target, or forgets any when the opening page knew none. */
	readonly save: (
		target: ComposeDraftTarget,
		recipientLiveness: NudgeRecipientLiveness | undefined,
	) => void;
	readonly clear: () => void;
}

export function createComposeRecipientStore(props: {
	readonly storage: ComposeDraftStorage;
	readonly personId: string;
	readonly organizationId: string;
}): ComposeRecipientStore {
	const storageKey = composeRecipientStorageKey(props.personId, props.organizationId);
	const clear = (): void => {
		props.storage.removeItem(storageKey);
	};
	return {
		loadFor: (target): NudgeRecipientLiveness | undefined => {
			const serialized = props.storage.getItem(storageKey);
			if (serialized === null) return undefined;
			let parsedJson: unknown;
			try {
				parsedJson = JSON.parse(serialized);
			} catch {
				return undefined;
			}
			const stored = storedComposeRecipientSchema.safeParse(parsedJson);
			if (!stored.success || stored.data.targetKey !== computeDraftTargetKey(target)) {
				return undefined;
			}
			return stored.data.recipientLiveness;
		},
		save: (target, recipientLiveness): void => {
			if (recipientLiveness === undefined) {
				clear();
				return;
			}
			props.storage.setItem(
				storageKey,
				JSON.stringify({ targetKey: computeDraftTargetKey(target), recipientLiveness }),
			);
		},
		clear,
	};
}
