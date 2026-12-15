function isUsableStorage(value: unknown): value is Storage {
	return (
		value !== null &&
		typeof value === 'object' &&
		'getItem' in value &&
		typeof value.getItem === 'function' &&
		'setItem' in value &&
		typeof value.setItem === 'function' &&
		'removeItem' in value &&
		typeof value.removeItem === 'function'
	);
}

/** Some hosts expose a placeholder even when browser storage is unavailable. */
export function usableLocalStorage(): Storage | null {
	try {
		const storage = typeof window === 'undefined' ? null : window.localStorage;
		return isUsableStorage(storage) ? storage : null;
	} catch {
		return null;
	}
}
