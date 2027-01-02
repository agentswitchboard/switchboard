import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import type {
	PersonLinkCallAnswer,
	PersonLinkCallName,
	PersonLinkCallBody,
} from '#sign-in-core/person-link/person-link-calls';
const uuidV7 = z.uuidv7();
export interface CallCodec<Name extends PersonLinkCallName> {
	readonly body: z.ZodType<PersonLinkCallBody<Name>>;
	readonly answer: z.ZodType<PersonLinkCallAnswer<Name>>;
}
/** Why central did not run a call, as central tags it. Only a lapsed authority ends the link. */
export const linkCallRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('unknownCall') }),
	z.strictObject({ kind: z.literal('wrongTarget') }),
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('authorityLapsed'),
		cause: z.enum(['revoked', 'expired', 'inactive']),
	}),
	z.strictObject({ kind: z.literal('sessionProofNotAccepted') }),
	z.strictObject({ kind: z.literal('centralFault') }),
]);
export type LinkCallRefusal = z.infer<typeof linkCallRefusalSchema>;

/** Close code central sends when the person must reconnect with a fresh link token. */
export const personLinkReconnectCloseCode = 4104;

export type PersonLinkSocketEvent =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'closed'; readonly code: number };

/** A WebSocket-like port: the browser and Node adapters wrap their own socket in it. */
export interface PersonLinkSocket {
	readonly send: (text: string) => void;
	readonly next: () => Promise<PersonLinkSocketEvent>;
}

export type PersonLinkCallOutcome<Name extends PersonLinkCallName> =
	| { readonly kind: 'answered'; readonly answer: PersonLinkCallAnswer<Name> }
	| { readonly kind: 'refused'; readonly reason: LinkCallRefusal }
	/** Central closed the link: a new link token is needed before trying again. */
	| { readonly kind: 'reconnect'; readonly code: number }
	| { readonly kind: 'protocol-violation'; readonly detail: string };

// Validate the outer frame separately. The correlated call selects the body schema.
const personLinkMessageSchema = z.strictObject({
	call: z.string(),
	envelope: z.strictObject({ target: z.string(), body: z.unknown() }),
});
const callEnvelopeSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: personLinkMessageSchema,
});
const replyEnvelopeSchema = z.strictObject({
	kind: z.literal('centralCallReply'),
	correlationId: uuidV7,
	result: z.discriminatedUnion('kind', [
		z.strictObject({
			kind: z.literal('answered'),
			reply: personLinkMessageSchema,
		}),
		z.strictObject({ kind: z.literal('refused'), reason: linkCallRefusalSchema }),
	]),
});

export const liveTopicSchema = z.enum(['approvals', 'machines', 'boards', 'inbox', 'workspaces']);
export type LiveTopic = z.infer<typeof liveTopicSchema>;
const topics = z.array(liveTopicSchema);
export const subscribeChangesEnvelopeSchema = z.strictObject({
	kind: z.literal('subscribeChanges'),
	topics,
});
export const changesSubscribedEnvelopeSchema = z.strictObject({
	kind: z.literal('changesSubscribed'),
	topics,
});
export const centralChangedEnvelopeSchema = z.strictObject({
	kind: z.literal('centralChanged'),
	topics,
});
export type SubscribeChangesEnvelope = z.infer<typeof subscribeChangesEnvelopeSchema>;
export type ChangesSubscribedEnvelope = z.infer<typeof changesSubscribedEnvelopeSchema>;
export type CentralChangedEnvelope = z.infer<typeof centralChangedEnvelopeSchema>;
export function encodeSubscribeChangesFrame(requested: readonly LiveTopic[]): string {
	return JSON.stringify(
		subscribeChangesEnvelopeSchema.parse({ kind: 'subscribeChanges', topics: requested }),
	);
}
export const incomingBrowserFrameSchema = z.discriminatedUnion('kind', [
	replyEnvelopeSchema,
	changesSubscribedEnvelopeSchema,
	centralChangedEnvelopeSchema,
]);

export type PersonLinkCallFrame = z.input<typeof callEnvelopeSchema>;
export type PersonLinkReplyFrame = z.output<typeof replyEnvelopeSchema>;

/** Encodes one `callCentral` frame for the person's own organization. */
export function encodeCallFrame<Name extends PersonLinkCallName>(
	props: {
		readonly call: Name;
		readonly correlationId: string;
		readonly organizationId: string;
		readonly body: PersonLinkCallBody<Name>;
	},
	codec: CallCodec<Name>,
): string {
	const body = codec.body.parse(props.body);
	const frame = {
		kind: 'callCentral',
		correlationId: props.correlationId,
		request: { call: props.call, envelope: { target: props.organizationId, body } },
	} satisfies PersonLinkCallFrame;
	return JSON.stringify(callEnvelopeSchema.parse(frame));
}

/**
 * Sends one call and waits for its correlated reply. Central answers calls on a link in order,
 * so any other frame before the reply is a protocol violation rather than something to skip.
 */
export async function sendCallFrame<Name extends PersonLinkCallName>(
	props: {
		readonly socket: PersonLinkSocket;
		readonly call: Name;
		readonly correlationId: string;
		readonly organizationId: string;
		readonly body: PersonLinkCallBody<Name>;
	},
	codec: CallCodec<Name>,
): Promise<PersonLinkCallOutcome<Name>> {
	props.socket.send(encodeCallFrame(props, codec));
	const event = await props.socket.next();
	if (event.kind === 'closed') return { kind: 'reconnect', code: event.code };
	return decodeReplyFrame(
		{
			call: props.call,
			correlationId: props.correlationId,
			organizationId: props.organizationId,
			text: event.text,
		},
		codec,
	);
}

/** Decodes one reply frame against the call that was sent. */
export function decodeReplyFrame<Name extends PersonLinkCallName>(
	props: {
		readonly call: Name;
		readonly correlationId: string;
		readonly organizationId: string;
		readonly text: string;
	},
	codec: CallCodec<Name>,
): PersonLinkCallOutcome<Name> {
	let frame: unknown;
	try {
		frame = JSON.parse(props.text);
	} catch {
		return { kind: 'protocol-violation', detail: 'reply is not JSON' };
	}
	const reply = replyEnvelopeSchema.safeParse(frame);
	if (!reply.success) return { kind: 'protocol-violation', detail: 'reply frame shape' };
	return decodeCorrelatedReply(props, reply.data, codec);
}

export function decodeCorrelatedReply<Name extends PersonLinkCallName>(
	props: { readonly call: Name; readonly correlationId: string; readonly organizationId: string },
	frame: PersonLinkReplyFrame,
	codec: CallCodec<Name>,
): PersonLinkCallOutcome<Name> {
	if (frame.correlationId !== props.correlationId)
		return { kind: 'protocol-violation', detail: 'reply correlation' };
	const result = frame.result;
	if (result.kind === 'refused') return { kind: 'refused', reason: result.reason };
	if (result.reply.call !== props.call || result.reply.envelope.target !== props.organizationId)
		return { kind: 'protocol-violation', detail: 'reply names another call or organization' };
	const answer = codec.answer.safeParse(result.reply.envelope.body);
	if (!answer.success) return { kind: 'protocol-violation', detail: 'answer shape' };
	return { kind: 'answered', answer: answer.data };
}
