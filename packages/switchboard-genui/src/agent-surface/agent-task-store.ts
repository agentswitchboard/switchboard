import {
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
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
 * Where agent tasks live for the page's life: in memory only, one record per person and
 * organization (D20). A record is the active task or a marker naming the task that ended. Nothing
 * here touches browser storage, so a page load starts with no task.
 */
export interface AgentTaskMemory {
	readonly read: (personId: string, organizationId: string) => StoredAgentTask | null;
	readonly write: (personId: string, organizationId: string, record: StoredAgentTask) => void;
	/** Forgets every task and ended marker of this person, in every organization (R7 sign-out). */
	readonly clearPerson: (personId: string) => void;
}

export function createAgentTaskMemory(): AgentTaskMemory {
	const records = new Map<
		string,
		{ readonly personId: string; readonly record: StoredAgentTask }
	>();
	const recordKey = (personId: string, organizationId: string): string =>
		JSON.stringify([personId, organizationId]);
	return {
		read: (personId, organizationId): StoredAgentTask | null =>
			records.get(recordKey(personId, organizationId))?.record ?? null,
		write: (personId, organizationId, record): void => {
			records.set(recordKey(personId, organizationId), {
				personId,
				record: StoredAgentTaskSchema.parse(record),
			});
		},
		clearPerson: (personId): void => {
			for (const [key, entry] of records) {
				if (entry.personId === personId) records.delete(key);
			}
		},
	};
}

export interface AgentTaskStore {
	readonly personId: string;
	readonly organizationId: string;
	/** What memory holds now, without changing it. */
	readonly read: () => AgentTaskSnapshot;
	/** Coming back to this organization: a task left `working` returns as interrupted (page-changed). */
	readonly restore: () => RestoreResult;
	/** Starts a new task at revision 0; refused as a conflict while another task is active here. */
	readonly startTask: (
		task: Omit<AgentTask, 'personId' | 'organizationId' | 'revision'>,
	) => TaskWriteOutcome;
	/**
	 * Saves `next`, whose `revision` is the revision the caller derived it from. Written with the
	 * revision advanced by one only when memory still holds that revision of the same task; a task
	 * that ended stays ended.
	 */
	readonly saveTask: (next: AgentTask) => TaskWriteOutcome;
	/** Replaces the task with the marker naming it, so no late answer can bring it back (D29). */
	readonly endTask: (taskId: string) => void;
}

/**
 * The only writer of one person's agent task in one organization (M3), in memory (D20). Every write
 * compares the task and revision it was derived from: an ended task never comes back, and a write
 * from an older revision is refused with the newer task.
 */
export function createAgentTaskStore(props: {
	readonly memory: AgentTaskMemory;
	readonly personId: string;
	readonly organizationId: string;
}): AgentTaskStore {
	const { memory, personId, organizationId } = props;
	const readRecord = (): StoredAgentTask | null => memory.read(personId, organizationId);
	const writeRecord = (record: StoredAgentTask): void => {
		memory.write(personId, organizationId, record);
	};
	const conflict = (winningTask: AgentTask): TaskWriteOutcome => ({
		kind: 'conflict',
		winningTask,
		message: agentTaskConflictMessage,
	});

	function read(): AgentTaskSnapshot {
		const record = readRecord();
		if (record === null) return { kind: 'none' };
		return record.kind === 'ended'
			? { kind: 'ended', taskId: record.taskId }
			: { kind: 'active', task: record.task };
	}

	function restore(): RestoreResult {
		const record = readRecord();
		if (record === null || record.kind === 'ended') return { kind: 'none' };
		const { task } = record;
		if (task.state.kind === 'committing') {
			const checking: AgentTask = {
				...task,
				revision: task.revision + 1,
				state: { kind: 'unconfirmed' },
				draft: task.draft === null ? null : { ...task.draft, phase: 'unconfirmed' },
			};
			writeRecord({ kind: 'active', task: checking });
			return { kind: 'restored', task: checking };
		}
		if (task.state.kind !== 'working') return { kind: 'restored', task };
		const interrupted: AgentTask = {
			...task,
			revision: task.revision + 1,
			state: { kind: 'interrupted', turnId: task.state.turnId, reason: 'page-changed' },
		};
		writeRecord({ kind: 'active', task: interrupted });
		return { kind: 'restored', task: interrupted };
	}

	function startTask(
		task: Omit<AgentTask, 'personId' | 'organizationId' | 'revision'>,
	): TaskWriteOutcome {
		const started = AgentTaskSchema.parse({ ...task, personId, organizationId, revision: 0 });
		const record = readRecord();
		if (record?.kind === 'active') return conflict(record.task);
		if (record?.kind === 'ended' && record.taskId === started.taskId) {
			return { kind: 'ended', taskId: started.taskId };
		}
		writeRecord({ kind: 'active', task: started });
		return { kind: 'written', task: started };
	}

	function saveTask(next: AgentTask): TaskWriteOutcome {
		if (next.personId !== personId || next.organizationId !== organizationId) {
			throw new Error('An agent task is saved only in the organization it was started in');
		}
		const parsedNext = AgentTaskSchema.parse(next);
		const record = readRecord();
		if (record === null || record.kind === 'ended') {
			return { kind: 'ended', taskId: parsedNext.taskId };
		}
		const current = record.task;
		if (current.taskId !== parsedNext.taskId || current.revision !== parsedNext.revision) {
			return conflict(current);
		}
		const written: AgentTask = { ...parsedNext, revision: current.revision + 1 };
		writeRecord({ kind: 'active', task: written });
		return { kind: 'written', task: written };
	}

	function endTask(taskId: string): void {
		const record = readRecord();
		// A newer task started here after this one must not be touched by ending this one.
		if (record?.kind === 'active' && record.task.taskId !== taskId) return;
		writeRecord({ kind: 'ended', taskId });
	}

	return { personId, organizationId, read, restore, startTask, saveTask, endTask };
}

/**
 * Sign-out (R7): forgets every task, exchange, draft and ended marker of the person in memory, and
 * removes every placement they left in browser storage. `knownOrganizationIds` covers a storage
 * that cannot list its keys.
 */
export function clearAgentSurfaceForPerson(props: {
	readonly memory: AgentTaskMemory | null;
	readonly storage: AgentSurfaceEnumerableStorage | null;
	readonly personId: string;
	readonly knownOrganizationIds?: readonly string[];
}): void {
	props.memory?.clearPerson(props.personId);
	if (props.storage !== null) {
		clearAgentSurfaceKeysForPerson(props.storage, props.personId, props.knownOrganizationIds ?? []);
	}
}
