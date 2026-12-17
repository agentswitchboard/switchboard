import { z } from 'zod';

z.config({ jitless: true });

/**
 * One browser-local compose draft per person and organization: who it is addressed to, its Markdown body,
 * whether the floating composer is open or minimized, and the send attempt (if any) that the
 * body is waiting on. The send attempt's operation ID is reused for a retry of the same body to
 * the same target, so a reply lost in transit never turns into a duplicate post or nudge.
 */

const boardThreadTargetSchema = z
	.object({
		kind: z.literal('boardThread'),
		workspaceId: z.string(),
		workspaceLabel: z.string(),
		threadId: z.string().nullable(),
		threadLabel: z.string().nullable(),
	})
	.readonly();

const directNudgeTargetSchema = z
	.object({
		kind: z.literal('directNudge'),
		workspaceId: z.string(),
		workspaceLabel: z.string(),
		machineId: z.string(),
		machineLabel: z.string(),
		sessionId: z.string(),
		recipientLabel: z.string(),
		sourceThreadId: z.string().nullable(),
		sourceThreadLabel: z.string().nullable(),
	})
	.readonly();

export const composeDraftTargetSchema = z.discriminatedUnion('kind', [
	boardThreadTargetSchema,
	directNudgeTargetSchema,
]);

export const pendingComposeWriteSchema = z
	.object({
		operationId: z.string().min(1),
		bodyHash: z.string().min(1),
		targetKey: z.string().min(1),
	})
	.readonly();

export const composeDraftSchema = z
	.object({
		target: composeDraftTargetSchema,
		markdown: z.string(),
		uiState: z.enum(['open', 'minimized']),
		pendingWrite: pendingComposeWriteSchema.nullable(),
	})
	.readonly();

export type ComposeDraftTarget = z.infer<typeof composeDraftTargetSchema>;
export type BoardThreadComposeTarget = z.infer<typeof boardThreadTargetSchema>;
export type DirectNudgeComposeTarget = z.infer<typeof directNudgeTargetSchema>;
export type PendingComposeWrite = z.infer<typeof pendingComposeWriteSchema>;
export type ComposeDraft = z.infer<typeof composeDraftSchema>;
export type ComposeDraftUiState = ComposeDraft['uiState'];

/** Where a send goes once the target is fully resolved (a board post needs a chosen thread). */
export type ComposeSendTarget =
	| { readonly kind: 'boardThread'; readonly workspaceId: string; readonly threadId: string }
	| {
			readonly kind: 'directNudge';
			readonly workspaceId: string;
			readonly machineId: string;
			readonly sessionId: string;
	  };

/** One send of the draft body, carrying the idempotency key the caller passes to the write. */
export interface ComposeSendRequest {
	readonly operationId: string;
	readonly target: ComposeSendTarget;
	readonly markdown: string;
}

const FNV_64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_64_PRIME = 0x100000001b3n;
const UINT_64_MASK = 0xffffffffffffffffn;

/** Stable FNV-1a 64-bit fingerprint of the UTF-8 body: equal bodies, equal hashes. */
export function computeDraftBodyHash(markdown: string): string {
	let hash = FNV_64_OFFSET_BASIS;
	for (const byte of new TextEncoder().encode(markdown)) {
		hash = ((hash ^ BigInt(byte)) * FNV_64_PRIME) & UINT_64_MASK;
	}
	return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

/** Identity of where a draft is addressed; display labels are not part of it. */
export function computeDraftTargetKey(target: ComposeDraftTarget): string {
	switch (target.kind) {
		case 'boardThread':
			return JSON.stringify(['boardThread', target.workspaceId, target.threadId]);
		case 'directNudge':
			return JSON.stringify([
				'directNudge',
				target.workspaceId,
				target.machineId,
				target.sessionId,
			]);
	}
}

/** The send destination, or null while a board post still has no thread chosen. */
export function resolveComposeSendTarget(target: ComposeDraftTarget): ComposeSendTarget | null {
	switch (target.kind) {
		case 'boardThread':
			return target.threadId === null
				? null
				: { kind: 'boardThread', workspaceId: target.workspaceId, threadId: target.threadId };
		case 'directNudge':
			return {
				kind: 'directNudge',
				workspaceId: target.workspaceId,
				machineId: target.machineId,
				sessionId: target.sessionId,
			};
	}
}

export function createComposeDraft(target: ComposeDraftTarget, markdown = ''): ComposeDraft {
	return { target, markdown, uiState: 'open', pendingWrite: null };
}

/** A new body is a new message: it drops the earlier send attempt's operation ID. */
export function editComposeDraftMarkdown(draft: ComposeDraft, markdown: string): ComposeDraft {
	if (markdown === draft.markdown) return draft;
	return { ...draft, markdown, pendingWrite: null };
}

/** A new destination drops the earlier send attempt; relabelling the same destination keeps it. */
export function retargetComposeDraft(
	draft: ComposeDraft,
	target: ComposeDraftTarget,
): ComposeDraft {
	const sameDestination = computeDraftTargetKey(target) === computeDraftTargetKey(draft.target);
	return { ...draft, target, pendingWrite: sameDestination ? draft.pendingWrite : null };
}

export function setComposeDraftUiState(
	draft: ComposeDraft,
	uiState: ComposeDraftUiState,
): ComposeDraft {
	return uiState === draft.uiState ? draft : { ...draft, uiState };
}

export interface ComposeDraftSendStart {
	readonly draft: ComposeDraft;
	readonly request: ComposeSendRequest;
}

/**
 * Starts (or retries) a send. A retry of the same body to the same destination reuses the
 * pending operation ID; anything else gets a fresh one. Null while the destination is unresolved.
 */
export function beginComposeDraftSend(
	draft: ComposeDraft,
	createOperationId: () => string,
): ComposeDraftSendStart | null {
	const sendTarget = resolveComposeSendTarget(draft.target);
	if (sendTarget === null) return null;
	const bodyHash = computeDraftBodyHash(draft.markdown);
	const targetKey = computeDraftTargetKey(draft.target);
	const pending = draft.pendingWrite;
	const pendingWrite: PendingComposeWrite =
		pending !== null && pending.bodyHash === bodyHash && pending.targetKey === targetKey
			? pending
			: { operationId: createOperationId(), bodyHash, targetKey };
	return {
		draft: pendingWrite === pending ? draft : { ...draft, pendingWrite },
		request: {
			operationId: pendingWrite.operationId,
			target: sendTarget,
			markdown: draft.markdown,
		},
	};
}

/**
 * A confirmed send clears the draft only when the draft still waits on that very operation.
 * An edit made while the send was in flight dropped its pendingWrite, so the newer text survives.
 */
export function confirmComposeDraftSend(
	draft: ComposeDraft,
	confirmedOperationId: string,
): ComposeDraft | null {
	return draft.pendingWrite?.operationId === confirmedOperationId ? null : draft;
}

/** The slice of Web Storage the draft store uses; `window.localStorage` satisfies it. */
export type ComposeDraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type ComposeDraftEnumerableStorage = ComposeDraftStorage &
	Partial<Pick<Storage, 'length' | 'key'>>;

export function composeDraftStorageKey(personId: string, organizationId: string): string {
	return `switchboard:compose-draft:v1:${personId}:${organizationId}`;
}

export function clearComposeDraftKeysForPerson(
	storage: ComposeDraftEnumerableStorage,
	personId: string,
	knownOrganizationIds: readonly string[] = [],
): void {
	const prefix = composeDraftStorageKey(personId, '');
	const keys = new Set(knownOrganizationIds.map((id) => composeDraftStorageKey(personId, id)));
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

/** Parses a stored draft; anything malformed reads as no draft rather than throwing. */
export function parseStoredComposeDraft(serialized: string | null): ComposeDraft | null {
	if (serialized === null) return null;
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(serialized);
	} catch {
		return null;
	}
	const parsedDraft = composeDraftSchema.safeParse(parsedJson);
	return parsedDraft.success ? parsedDraft.data : null;
}

export interface ComposeDraftStore {
	readonly load: () => ComposeDraft | null;
	readonly save: (draft: ComposeDraft) => void;
	readonly clear: () => void;
	/** Applies a confirmed send to the stored draft and returns what remains (null once cleared). */
	readonly confirmSend: (confirmedOperationId: string) => ComposeDraft | null;
}

export function createComposeDraftStore(props: {
	readonly storage: ComposeDraftStorage;
	readonly personId: string;
	readonly organizationId: string;
}): ComposeDraftStore {
	const storageKey = composeDraftStorageKey(props.personId, props.organizationId);
	const load = (): ComposeDraft | null =>
		parseStoredComposeDraft(props.storage.getItem(storageKey));
	const save = (draft: ComposeDraft): void => {
		props.storage.setItem(storageKey, JSON.stringify(draft));
	};
	const clear = (): void => {
		props.storage.removeItem(storageKey);
	};
	return {
		load,
		save,
		clear,
		confirmSend: (confirmedOperationId): ComposeDraft | null => {
			const current = load();
			if (current === null) return null;
			const remaining = confirmComposeDraftSend(current, confirmedOperationId);
			if (remaining === null) clear();
			return remaining;
		},
	};
}
