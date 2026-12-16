import type {
	WorkspaceAuthorityStore,
	WorkspaceAuthorityTransaction,
} from '#tool-host-core/workspace-authority/models/workspace-authority-store';

function compareUtf8Bytes(left: string, right: string): number {
	const encoder = new TextEncoder();
	const leftBytes = encoder.encode(left);
	const rightBytes = encoder.encode(right);
	for (let index = 0; index < Math.min(leftBytes.length, rightBytes.length); index += 1) {
		const difference = (leftBytes[index] ?? 0) - (rightBytes[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return leftBytes.length - rightBytes.length;
}

/** Process-local conformance store; reopening it does not prove durable storage. */
export function createVolatileAuthorityStore(): WorkspaceAuthorityStore {
	let committed = new Map<string, unknown>();
	let pending: Promise<unknown> = Promise.resolve();
	function transaction<TResult>(
		decide: (storage: WorkspaceAuthorityTransaction) => Promise<TResult>,
	): Promise<TResult> {
		const result = pending.then(async () => {
			const staged = structuredClone(committed);
			const storage: WorkspaceAuthorityTransaction = {
				read: async (key) => structuredClone(staged.get(key)),
				write: async (key, value) => {
					staged.set(key, structuredClone(value));
				},
				delete: async (keyOrKeys) => {
					for (const key of typeof keyOrKeys === 'string' ? [keyOrKeys] : keyOrKeys)
						staged.delete(key);
				},
				list: async (options) =>
					new Map(
						[...staged]
							.filter(
								([key]) =>
									(options.start === undefined || compareUtf8Bytes(key, options.start) >= 0) &&
									(options.startAfter === undefined ||
										compareUtf8Bytes(key, options.startAfter) > 0) &&
									(options.end === undefined || compareUtf8Bytes(key, options.end) < 0),
							)
							.toSorted(([left], [right]) => compareUtf8Bytes(left, right))
							.slice(0, options.limit)
							.map(([key, value]) => [key, structuredClone(value)]),
					),
			};
			const answer = await decide(storage);
			committed = staged;
			return answer;
		});
		pending = result.catch(() => undefined);
		return result;
	}
	return {
		transaction,
		read: (key) => transaction(async (storage) => storage.read(key)),
		write: (key, value) => transaction(async (storage) => storage.write(key, value)),
		delete: (keyOrKeys) => transaction(async (storage) => storage.delete(keyOrKeys)),
		list: (options) => transaction(async (storage) => storage.list(options)),
	};
}
