import type { z } from 'zod';

import type { AssertWireType, WireTypesEqual } from '#sign-in-core/central-link/wire-type-equality';
import type * as Wire from '#sign-in-core/person-link/generated/central-person-link.gen';
import type {
	KnownAuditRecord,
	LinkCallRefusal,
	PersonLinkCallFrame,
	PersonLinkCallName,
	PersonLinkReplyFrame,
	WireApprovalRequestView,
	personLinkCalls,
	personLinkReconnectCloseCode,
} from '#sign-in-core/person-link/person-link-calls';
import type {
	LiveTopic,
	SubscribeChangesEnvelope,
	ChangesSubscribedEnvelope,
	CentralChangedEnvelope,
} from '#sign-in-core/person-link/person-link-core-frame';

// JSON omits undefined object properties. Keep required keys and explicit nulls intact.
type JsonRequest<Body> = {
	[Key in keyof Body]: Pick<Body, Key> extends Required<Pick<Body, Key>>
		? Body[Key]
		: Exclude<Body[Key], undefined>;
};

type Requests = {
	[Name in PersonLinkCallName]: JsonRequest<z.input<(typeof personLinkCalls)[Name]['body']>>;
};

// Only the display decoder can synthesize 'unknown'. Preserve every other field and arm.
type KnownChangeRecords<Answer> = Answer extends { result: 'records'; records: (infer Item)[] }
	? {
			[Key in keyof Answer]: Key extends 'records'
				? Exclude<Item, { kind: 'unknown' }>[]
				: Answer[Key];
		}
	: Answer;

// The same for a request kind this page does not know: only the known arms are Central's.
type KnownApprovalRequestView<View> = Exclude<View, { kind: 'unknown' }>;
type KnownApprovalViews<Answer> = Answer extends { kind: 'page'; items: (infer Item)[] }
	? {
			[Key in keyof Answer]: Key extends 'items' ? KnownApprovalRequestView<Item>[] : Answer[Key];
		}
	: Answer extends { kind: 'request'; view: infer View }
		? { [Key in keyof Answer]: Key extends 'view' ? KnownApprovalRequestView<View> : Answer[Key] }
		: Answer;

type DecodedAnswer<Name extends PersonLinkCallName> = z.output<
	(typeof personLinkCalls)[Name]['answer']
>;
type Replies = {
	[Name in PersonLinkCallName]: Name extends 'readOrganizationChangeRecords'
		? KnownChangeRecords<DecodedAnswer<Name>>
		: Name extends 'listPersonApprovals' | 'readPersonApproval'
			? KnownApprovalViews<DecodedAnswer<Name>>
			: DecodedAnswer<Name>;
};

type ProducerRequests = {
	[Request in Wire.PersonLinkRequest_Deserialize as Request['call']]: Request['envelope']['body'];
};
type ProducerReplies = {
	[Reply in Wire.PersonLinkReply_Serialize as Reply['call']]: Reply['envelope']['body'];
};

// Narrow the dispatch fields without dropping keys or changing their optionality.
type BindField<Frame, Field extends keyof Frame, Value> = {
	[Key in keyof Frame]: Key extends Field ? Value : Frame[Key];
};

type BindMessage<
	Message extends PersonLinkCallFrame['request'],
	Bodies extends Record<PersonLinkCallName, unknown>,
> = {
	[Name in PersonLinkCallName]: BindField<
		BindField<Message, 'call', Name & Message['call']>,
		'envelope',
		BindField<Message['envelope'], 'body', Bodies[Name] & Message['envelope']['body']>
	>;
}[PersonLinkCallName];

type CallEnvelope = BindField<
	PersonLinkCallFrame,
	'request',
	BindMessage<PersonLinkCallFrame['request'], Requests>
>;
type BindResult<Result> = Result extends {
	kind: 'answered';
	reply: infer Reply extends PersonLinkCallFrame['request'];
}
	? BindField<Result, 'reply', BindMessage<Reply, Replies>>
	: Result;
type ReplyEnvelope = BindField<
	PersonLinkReplyFrame,
	'result',
	BindResult<PersonLinkReplyFrame['result']>
>;

type ExtraFieldMatches = WireTypesEqual<
	Requests['listOrganizationWorkspaces'] & { note?: string },
	Wire.ListOrganizationWorkspaces_Deserialize
>;
type MissingRefusalMatches = WireTypesEqual<
	Exclude<LinkCallRefusal, { kind: 'wrongTarget' }>,
	Wire.LinkCallRefusal
>;
type WidenedCauseMatches = WireTypesEqual<
	| Exclude<LinkCallRefusal, { kind: 'authorityLapsed' }>
	| { kind: 'authorityLapsed'; cause: string },
	Wire.LinkCallRefusal
>;
type ToolRequestReplyMatches = WireTypesEqual<
	Exclude<KnownApprovalRequestView<WireApprovalRequestView>, { kind: 'providerToolRequest' }>,
	Wire.RequestView_Serialize
>;

type NoticeWithIdMatches = WireTypesEqual<
	CentralChangedEnvelope & { id: string },
	Wire.CentralChangedEnvelope
>;
export type PersonLinkWireParity = [
	AssertWireType<WireTypesEqual<LiveTopic, Wire.LiveTopic>>,
	AssertWireType<WireTypesEqual<SubscribeChangesEnvelope, Wire.SubscribeChangesEnvelope>>,
	AssertWireType<WireTypesEqual<ChangesSubscribedEnvelope, Wire.ChangesSubscribedEnvelope>>,
	AssertWireType<WireTypesEqual<CentralChangedEnvelope, Wire.CentralChangedEnvelope>>,
	// @ts-expect-error A notice cannot carry resource identifiers.
	AssertWireType<NoticeWithIdMatches>,
	AssertWireType<WireTypesEqual<Requests, ProducerRequests>>,
	AssertWireType<WireTypesEqual<Replies, ProducerReplies>>,
	AssertWireType<WireTypesEqual<KnownAuditRecord, Wire.AuditRecord>>,
	AssertWireType<WireTypesEqual<LinkCallRefusal, Wire.LinkCallRefusal>>,
	AssertWireType<WireTypesEqual<CallEnvelope, Wire.PersonLinkCallEnvelope_Deserialize>>,
	AssertWireType<WireTypesEqual<ReplyEnvelope, Wire.PersonLinkReplyEnvelope_Serialize>>,
	AssertWireType<
		WireTypesEqual<
			typeof personLinkReconnectCloseCode,
			typeof Wire.PERSON_LINK_RECONNECT_CLOSE_CODE
		>
	>,
	// @ts-expect-error Even an optional extra request field changes the exact keys.
	AssertWireType<ExtraFieldMatches>,
	// @ts-expect-error Leaving out a request kind Central sends is not hidden by the display fallback.
	AssertWireType<ToolRequestReplyMatches>,
	// @ts-expect-error Every refusal variant must be represented.
	AssertWireType<MissingRefusalMatches>,
	// @ts-expect-error An arbitrary string is not a machine link close code.
	AssertWireType<WidenedCauseMatches>,
];
