import {
	agentTaskStorageKey,
	clearAgentSurfaceKeysForPerson,
	createMemoryFallbackStorage,
	parseStoredJson,
	type AgentSurfaceEnumerableStorage,
	type AgentSurfaceStorage,
} from './agent-surface-storage';
import {
	AgentTaskSchema,
	agentTaskConflictMessage,
	StoredAgentTaskSchema,
	type AgentTask,
	type AgentTaskSnapshot,
	type RestoreResult,
	type StoredAgentTask,
	type TaskWriteOutcome,
} from './agent-task';

/**
 * Serializes the task's read-compare-write across every tab of this browser. The browser adapter
 * uses the Web Locks API; the in-process adapter queues callers in order inside one page.
 */
export interface AgentTaskLockPort {
	readonly withLock: <Result>(lockName: string, run: () => Promise<Result>) => Promise<Result>;
}

/** First come, first served inside one page, per lock name. */
export function createInProcessAgentTaskLock(): AgentTaskLockPort {
	const tails = new Map<string, Promise<void>>();
	return {
		withLock: async <Result>(lockName: string, run: () => Promise<Result>): Promise<Result> => {
			const previous = tails.get(lockName) ?? Promise.resolve();
			let release: () => void = (): void => {};
			const current = new Promise<void>((resolve) => {
				release = resolve;
			});
			const tail = previous.then(() => current);
			tails.set(lockName, tail);
			await previous;
			try {
				return await run();
			} finally {
				release();
				if (tails.get(lockName) === tail) tails.delete(lockName);
			}
		},
	};
}

const sharedInProcessLock = createInProcessAgentTaskLock();

function browserLockManager(): LockManager | null {
	if (typeof navigator === 'undefined' || !('locks' in navigator)) return null;
	return navigator.locks;
}

/**
 * The Web Locks API when the browser has it (every tab of the origin shares the lock); otherwise
 * the page's own queue, which still serializes this page's writers.
 */
export function createBrowserAgentTaskLock(): AgentTaskLockPort {
	const locks = browserLockManager();
	if (locks === null) return sharedInProcessLock;
	return {
		withLock: <Result>(lockName: string, run: () => Promise<Result>): Promise<Result> =>
			new Promise<Result>((resolve, reject) => {
				void locks
					.request(lockName, async (): Promise<void> => {
						try {
							resolve(await run());
						} catch (error) {
							reject(error);
						}
					})
					.catch(reject);
			}),
	};
}

export interface AgentTaskStore {
	readonly storageKey: string;
	readonly personId: string;
	readonly organizationId: string;
	/** What storage holds now, without changing it (focus refresh, R6). */
	readonly read: () => AgentTaskSnapshot;
	/** A page load's restore: `working` comes back saved as interrupted (page-changed). */
	readonly restore: () => Promise<RestoreResult>;
	/**
	 * Starts a new task at revision 0. Refused as a conflict when another tab already has an active
	 * task here; the winning task is that tab's.
	 */
	readonly startTask: (
		task: Omit<AgentTask, 'personId' | 'organizationId' | 'revision'>,
	) => Promise<TaskWriteOutcome>;
	/**
	 * Saves `next`, whose `revision` is the revision the caller derived it from. Written with the
	 * revision advanced by one only when storage still holds that revision of the same task.
	 */
	readonly saveTask: (next: AgentTask) => Promise<TaskWriteOutcome>;
	/** Replaces the task with the marker naming it, so no late writer can bring it back. */
	readonly endTask: (taskId: string) => Promise<void>;
	/** Removes every placement and task record of this person, in every organization (R7). */
	readonly clearForPerson: (knownOrganizationIds?: readonly string[]) => void;
}

type StoredRead =
	| { readonly kind: 'none' }
	| { readonly kind: 'unreadable' }
	| { readonly kind: 'stored'; readonly record: StoredAgentTask };

/**
 * The only writer of one person's agent task in one organization (M3). Every write is a
 * read-compare-write under a lock keyed by the storage key: an ended task never comes back, and a
 * write derived from an older revision is refused with the winning task.
 */
export function createAgentTaskStore(props: {
	readonly storage: AgentSurfaceEnumerableStorage | null;
	readonly personId: string;
	readonly organizationId: string;
	readonly lock?: AgentTaskLockPort;
}): AgentTaskStore {
	const { personId, organizationId } = props;
	const storageKey = agentTaskStorageKey(personId, organizationId);
	const storage: AgentSurfaceStorage = createMemoryFallbackStorage(props.storage);
	const lock = props.lock ?? createBrowserAgentTaskLock();

	function readStored(): StoredRead {
		const serialized = storage.getItem(storageKey);
		if (serialized === null) return { kind: 'none' };
		const parsed = StoredAgentTaskSchema.safeParse(parseStoredJson(serialized));
		return parsed.success ? { kind: 'stored', record: parsed.data } : { kind: 'unreadable' };
	}

	function writeStored(record: StoredAgentTask): void {
		storage.setItem(storageKey, JSON.stringify(StoredAgentTaskSchema.parse(record)));
	}

	function belongsHere(task: AgentTask): boolean {
		return task.personId === personId && task.organizationId === organizationId;
	}

	function conflict(winningTask: AgentTask): TaskWriteOutcome {
		return { kind: 'conflict', winningTask, message: agentTaskConflictMessage };
	}

	function read(): AgentTaskSnapshot {
		const stored = readStored();
		if (stored.kind !== 'stored') return { kind: 'none' };
		if (stored.record.kind === 'ended') return { kind: 'ended', taskId: stored.record.taskId };
		return belongsHere(stored.record.task)
			? { kind: 'active', task: stored.record.task }
			: { kind: 'none' };
	}

	async function restore(): Promise<RestoreResult> {
		return lock.withLock(storageKey, async (): Promise<RestoreResult> => {
			const stored = readStored();
			if (stored.kind === 'none') return { kind: 'none' };
			if (stored.kind === 'unreadable') return { kind: 'discarded', reason: 'unreadable' };
			if (stored.record.kind === 'ended') return { kind: 'none' };
			const { task } = stored.record;
			if (!belongsHere(task)) return { kind: 'discarded', reason: 'other-organization' };
			if (task.state.kind !== 'working') return { kind: 'restored', task };
			const interrupted: AgentTask = {
				...task,
				revision: task.revision + 1,
				state: { kind: 'interrupted', turnId: task.state.turnId, reason: 'page-changed' },
			};
			writeStored({ kind: 'active', task: interrupted });
			return { kind: 'restored', task: interrupted };
		});
	}

	async function startTask(
		task: Omit<AgentTask, 'personId' | 'organizationId' | 'revision'>,
	): Promise<TaskWriteOutcome> {
		const started = AgentTaskSchema.parse({ ...task, personId, organizationId, revision: 0 });
		return lock.withLock(storageKey, async (): Promise<TaskWriteOutcome> => {
			const stored = readStored();
			if (stored.kind === 'stored') {
				if (stored.record.kind === 'active' && belongsHere(stored.record.task)) {
					return conflict(stored.record.task);
				}
				if (stored.record.kind === 'ended' && stored.record.taskId === started.taskId) {
					return { kind: 'ended', taskId: started.taskId };
				}
			}
			writeStored({ kind: 'active', task: started });
			return { kind: 'written', task: started };
		});
	}

	async function saveTask(next: AgentTask): Promise<TaskWriteOutcome> {
		if (!belongsHere(next)) {
			throw new Error('An agent task is saved only in the organization it was started in');
		}
		const parsedNext = AgentTaskSchema.parse(next);
		return lock.withLock(storageKey, async (): Promise<TaskWriteOutcome> => {
			const stored = readStored();
			if (stored.kind !== 'stored') return { kind: 'ended', taskId: parsedNext.taskId };
			if (stored.record.kind === 'ended') {
				return { kind: 'ended', taskId: parsedNext.taskId };
			}
			const current = stored.record.task;
			if (current.taskId !== parsedNext.taskId || current.revision !== parsedNext.revision) {
				return conflict(current);
			}
			const written: AgentTask = { ...parsedNext, revision: current.revision + 1 };
			writeStored({ kind: 'active', task: written });
			return { kind: 'written', task: written };
		});
	}

	async function endTask(taskId: string): Promise<void> {
		await lock.withLock(storageKey, async (): Promise<void> => {
			const stored = readStored();
			if (
				stored.kind === 'stored' &&
				stored.record.kind === 'active' &&
				stored.record.task.taskId !== taskId &&
				belongsHere(stored.record.task)
			) {
				// Another tab already started a newer task here; ending this one must not touch it.
				return;
			}
			writeStored({ kind: 'ended', taskId });
		});
	}

	function clearForPerson(knownOrganizationIds: readonly string[] = []): void {
		const enumerable = props.storage;
		if (enumerable !== null) {
			clearAgentSurfaceKeysForPerson(enumerable, personId, [
				organizationId,
				...knownOrganizationIds,
			]);
		}
		storage.removeItem(storageKey);
	}

	return {
		storageKey,
		personId,
		organizationId,
		read,
		restore,
		startTask,
		saveTask,
		endTask,
		clearForPerson,
	};
}
