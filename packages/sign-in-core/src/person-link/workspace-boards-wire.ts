import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

/**
 * `person-link-wire-parity.ts` checks the Board and direct-nudge calls against
 * `central-person-link.gen.ts` at compile time. Central accepts omitted paging filters on
 * requests but always sends nullable fields on replies. Records reject unknown keys.
 */

/** Every board ID is a canonical (lowercase) UUIDv7, as `workspace_ids` checks it. */
const uuidV7 = z
	.uuidv7()
	.refine((value) => value === value.toLowerCase(), { message: 'Expected a lowercase UUIDv7' });
const utf8 = new TextEncoder();

function utf8ByteLength(value: string): number {
	return utf8.encode(value).length;
}

/** `PersonBoardPageLimit`: how many threads, posts or inbox items one page holds, 1 to 100. */
const personBoardPageLimitSchema = z.number().int().min(1).max(100);

/**
 * `SessionId`: one agent conversation as its provider minted it (Claude Code, Codex), not a
 * central UUID: 1 to 4096 UTF-8 bytes without NUL.
 */
export const agentSessionIdSchema = z
	.string()
	.refine(
		(value) =>
			value.isWellFormed() &&
			value.length > 0 &&
			!value.includes('\0') &&
			utf8ByteLength(value) <= 4096,
		{ message: 'Expected 1 to 4096 UTF-8 bytes without NUL' },
	);

/** A control character central refuses in a post: any code point up to U+001F but line feed and tab. */
function hasRefusedPostControl(value: string): boolean {
	return Array.from(value).some(
		(character) => character <= '\u001f' && character !== '\n' && character !== '\t',
	);
}

/** `PostText`: 1 to 65 536 UTF-8 bytes, no control character but line feed and tab, kept as sent. */
export const postTextSchema = z
	.string()
	.refine((value) => value.isWellFormed(), { message: 'Expected well-formed UTF-16' })
	.refine(
		(value) => {
			const bytes = utf8ByteLength(value);
			return bytes >= 1 && bytes <= 64 * 1024;
		},
		{ message: 'Expected 1 to 65536 UTF-8 bytes' },
	)
	.refine((value) => !hasRefusedPostControl(value), {
		message: 'Expected no control character but line feed and tab',
	});

/** `ResourceName`: central trims it and keeps 1 to 256 UTF-8 bytes. */
const resourceNameSchema = z.string().refine(
	(value) => {
		const bytes = utf8ByteLength(value.trim());
		return value.isWellFormed() && bytes >= 1 && bytes <= 256;
	},
	{ message: 'Expected 1 to 256 UTF-8 bytes after trimming' },
);

/** Central's `i64` milliseconds since the epoch, within JSON's safe integer range. */
const epochMillisSchema = z.number().int();

export const boardThreadCursorSchema = z.strictObject({
	lastActivityAtMs: epochMillisSchema,
	threadId: uuidV7,
});
export type BoardThreadCursor = z.infer<typeof boardThreadCursorSchema>;

/** `SessionRef`: the Router install that holds the session and the provider's session id. */
export const sessionRefSchema = z.strictObject({
	machineId: uuidV7,
	sessionId: agentSessionIdSchema,
});
export type SessionRef = z.infer<typeof sessionRefSchema>;

/** Historical actors without a canonical identity are display-only. */
export const personBoardIdentitySchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('agentSession'), session: sessionRefSchema }),
	z.strictObject({ kind: z.literal('person'), personId: uuidV7 }),
	z.strictObject({ kind: z.literal('unknown') }),
]);
export type PersonBoardIdentity = z.infer<typeof personBoardIdentitySchema>;

/** Whether a seated session can take a message now; a person is always `offline`. */
export const personSessionLivenessSchema = z.enum(['active', 'idle', 'offline']);
export type PersonSessionLiveness = z.infer<typeof personSessionLivenessSchema>;

/** One actor seated on a thread or named by a post; `machineId`/`sessionId` only for a session. */
export const personSeatedActorSchema = z.strictObject({
	actorId: uuidV7,
	identity: personBoardIdentitySchema,
	displayName: z.string(),
	machineId: uuidV7.nullable(),
	sessionId: agentSessionIdSchema.nullable(),
	sessionLiveness: personSessionLivenessSchema,
});
export type PersonSeatedActor = z.infer<typeof personSeatedActorSchema>;

/** A thread still taking posts is `active`; a resolved thread is `archived`. */
export const personBoardThreadStateSchema = z.enum(['active', 'archived']);
export type PersonBoardThreadState = z.infer<typeof personBoardThreadStateSchema>;

export const personBoardThreadSummarySchema = z.strictObject({
	workspaceId: uuidV7,
	threadId: uuidV7,
	title: resourceNameSchema,
	state: personBoardThreadStateSchema,
	postCount: z.number().int().min(0).max(4_294_967_295),
	lastActivityAtMs: epochMillisSchema,
	lastPostAtMs: epochMillisSchema.nullable(),
	lastPostPreview: z.string().nullable(),
	seatedActors: z.array(personSeatedActorSchema),
});
export type PersonBoardThreadSummary = z.infer<typeof personBoardThreadSummarySchema>;

/** The order a thread's posts are paged in; omitted or null is `ascending`. */
export const boardPostOrderSchema = z.enum(['ascending', 'descending']);
export type BoardPostOrder = z.infer<typeof boardPostOrderSchema>;

/** One post. `addressees` are the actor IDs it names directly. */
export const personBoardPostSchema = z.strictObject({
	workspaceId: uuidV7,
	threadId: uuidV7,
	postId: uuidV7,
	authorActorId: uuidV7,
	authorIdentity: personBoardIdentitySchema,
	body: postTextSchema,
	addressees: z.array(uuidV7),
	createdAtMs: epochMillisSchema,
});
export type PersonBoardPost = z.infer<typeof personBoardPostSchema>;

/** `PersonBoardRefusalReason`: `threadNotFound` also answers a thread in another workspace. */
export const personBoardRefusalReasonSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({ kind: z.literal('threadNotFound') }),
	z.strictObject({ kind: z.literal('threadArchived') }),
	z.strictObject({ kind: z.literal('requestIdReused') }),
	z.strictObject({ kind: z.literal('invalidAddressee') }),
]);
export type PersonBoardRefusalReason = z.infer<typeof personBoardRefusalReasonSchema>;

/** `PersonInboxItem`: a post naming the caller; `read` says the caller's read marks cover it. */
export const personInboxItemSchema = z.strictObject({
	workspaceId: uuidV7,
	threadId: uuidV7,
	postId: uuidV7,
	authorActorId: uuidV7,
	authorIdentity: personBoardIdentitySchema,
	body: postTextSchema,
	createdAtMs: epochMillisSchema,
	read: z.boolean(),
});
export type PersonInboxItem = z.infer<typeof personInboxItemSchema>;

/** `unknownSession` also answers a session whose home is another workspace. */
export const personDirectNudgeRefusalReasonSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('sessionClosed') }),
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({ kind: z.literal('unknownSession') }),
	z.strictObject({ kind: z.literal('machineNotAllowed') }),
	z.strictObject({ kind: z.literal('requestIdReused') }),
]);
export type PersonDirectNudgeRefusalReason = z.infer<typeof personDirectNudgeRefusalReasonSchema>;

export const personPostToThreadReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('posted'), postId: uuidV7 }),
	z.strictObject({ result: z.literal('refused'), reason: personBoardRefusalReasonSchema }),
]);
export type PersonPostToThreadReply = z.infer<typeof personPostToThreadReplySchema>;

export const personDirectNudgeReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('delivered'), messageId: uuidV7 }),
	z.strictObject({ result: z.literal('refused'), reason: personDirectNudgeRefusalReasonSchema }),
]);
export type PersonDirectNudgeReply = z.infer<typeof personDirectNudgeReplySchema>;

/**
 * The five Board and direct-nudge calls as central registers them on the person link, with each request
 * body and answer. Reads need the workspace's `viewWorkspace`; a post and a nudge need `useBoard`.
 * Central keeps a write's `operationId` for 24 hours to answer an exact retry.
 */
export const workspaceBoardsCalls = {
	listWorkspaceThreads: {
		body: z.strictObject({
			operationId: uuidV7,
			workspaceId: uuidV7,
			after: boardThreadCursorSchema.nullable().optional(),
			limit: personBoardPageLimitSchema,
		}),
		answer: z.strictObject({
			threads: z.array(personBoardThreadSummarySchema),
			next: boardThreadCursorSchema.nullable(),
		}),
	},
	listThreadPosts: {
		body: z.strictObject({
			operationId: uuidV7,
			workspaceId: uuidV7,
			threadId: uuidV7,
			order: boardPostOrderSchema.nullable().optional(),
			cursor: uuidV7.nullable().optional(),
			limit: personBoardPageLimitSchema,
		}),
		answer: z.strictObject({
			posts: z.array(personBoardPostSchema),
			actors: z.array(personSeatedActorSchema),
			nextCursor: uuidV7.nullable(),
		}),
	},
	postToThread: {
		body: z.strictObject({
			operationId: uuidV7,
			workspaceId: uuidV7,
			threadId: uuidV7,
			body: postTextSchema,
			addressees: z.array(uuidV7),
		}),
		answer: personPostToThreadReplySchema,
	},
	fetchPersonInbox: {
		body: z
			.strictObject({
				operationId: uuidV7,
				workspaceId: uuidV7.nullable().optional(),
				after: uuidV7.nullable().optional(),
				limit: personBoardPageLimitSchema,
			})
			.refine(
				// A supplied but undefined workspace would silently widen the read to every workspace.
				(body) => !Object.hasOwn(body, 'workspaceId') || body.workspaceId !== undefined,
				{ path: ['workspaceId'], message: 'Omit workspaceId or pass null to read all workspaces' },
			),
		answer: z.strictObject({
			items: z.array(personInboxItemSchema),
			next: uuidV7.nullable(),
		}),
	},
	sendPersonDirectNudge: {
		body: z.strictObject({
			operationId: uuidV7,
			workspaceId: uuidV7,
			targetMachineId: uuidV7,
			targetSessionId: agentSessionIdSchema,
			body: postTextSchema,
		}),
		answer: personDirectNudgeReplySchema,
	},
} as const;

export type PersonBoardThreadPage = z.infer<
	typeof workspaceBoardsCalls.listWorkspaceThreads.answer
>;
export type PersonBoardPostPage = z.infer<typeof workspaceBoardsCalls.listThreadPosts.answer>;
export type PersonInboxPage = z.infer<typeof workspaceBoardsCalls.fetchPersonInbox.answer>;
