/**
 * Browser storage for the agent surface's placement (E1) only: where the surface sits, under a
 * versioned key namespaced by person and organization, cleared on sign-out (R7). The task, its
 * exchange and its draft never touch browser storage; they stay in memory (D20).
 */

/** The slice of Web Storage the placement writes through; `window.localStorage` satisfies it. */
export type AgentSurfaceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * A storage that can also list its keys, as `window.localStorage` can. Sign-out needs it to find
 * every organization's placement for one person.
 */
export type AgentSurfaceEnumerableStorage = AgentSurfaceStorage &
	Partial<Pick<Storage, 'length' | 'key'>>;

const AGENT_SURFACE_PLACEMENT_KEY_ROOT = 'switchboard:agent-surface:v1';

export function agentSurfacePlacementStorageKey(personId: string, organizationId: string): string {
	return `${AGENT_SURFACE_PLACEMENT_KEY_ROOT}:${personId}:${organizationId}`;
}

function listStorageKeys(storage: AgentSurfaceEnumerableStorage): readonly string[] {
	const { length, key } = storage;
	if (typeof length !== 'number' || typeof key !== 'function') return [];
	const keys: string[] = [];
	for (let index = 0; index < length; index += 1) {
		const storedKey = key.call(storage, index);
		if (storedKey !== null) keys.push(storedKey);
	}
	return keys;
}

/**
 * Removes every agent surface placement this person left in the storage, in every organization
 * (R7 sign-out). `knownOrganizationIds` covers storages that cannot list their keys. A storage
 * that throws is skipped: there is nothing left in it to remove.
 */
export function clearAgentSurfaceKeysForPerson(
	storage: AgentSurfaceEnumerableStorage,
	personId: string,
	knownOrganizationIds: readonly string[] = [],
): void {
	const personPrefix = `${AGENT_SURFACE_PLACEMENT_KEY_ROOT}:${personId}:`;
	const keysToRemove = new Set<string>();
	try {
		for (const storedKey of listStorageKeys(storage)) {
			if (storedKey.startsWith(personPrefix)) keysToRemove.add(storedKey);
		}
	} catch {
		// A storage that cannot be listed still gets the known organizations' keys removed below.
	}
	for (const organizationId of knownOrganizationIds) {
		keysToRemove.add(agentSurfacePlacementStorageKey(personId, organizationId));
	}
	for (const storedKey of keysToRemove) {
		try {
			storage.removeItem(storedKey);
		} catch {
			return;
		}
	}
}

/**
 * Wraps a storage so a denied, full or missing browser storage falls back to memory for the rest
 * of the page's life. Reads and writes never throw.
 */
export function createMemoryFallbackStorage(
	storage: AgentSurfaceStorage | null,
): AgentSurfaceStorage {
	const memory = new Map<string, string>();
	let useMemory = storage === null;
	function switchToMemory(): void {
		useMemory = true;
	}
	return {
		getItem: (storageKey): string | null => {
			if (!useMemory && storage !== null) {
				try {
					return storage.getItem(storageKey);
				} catch {
					switchToMemory();
				}
			}
			return memory.get(storageKey) ?? null;
		},
		setItem: (storageKey, value): void => {
			memory.set(storageKey, value);
			if (useMemory || storage === null) return;
			try {
				storage.setItem(storageKey, value);
			} catch {
				switchToMemory();
			}
		},
		removeItem: (storageKey): void => {
			memory.delete(storageKey);
			if (useMemory || storage === null) return;
			try {
				storage.removeItem(storageKey);
			} catch {
				switchToMemory();
			}
		},
	};
}

/** Parses JSON without throwing: `undefined` when the text is not JSON. */
export function parseStoredJson(serialized: string): unknown {
	try {
		const parsed: unknown = JSON.parse(serialized);
		return parsed;
	} catch {
		return undefined;
	}
}
