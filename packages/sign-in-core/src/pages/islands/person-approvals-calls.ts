import {
	encodeQuestionAnswer,
	questionAnswerExcessBytes,
	type ApprovalRequestRecord,
	type DecidedByLease,
	type ApprovalRequestStatus,
	type M2DecideAnswer,
	type OfferedOption,
	type QuestionField,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';

import type { OrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	ApprovalDecideReply,
	WireApprovalAnswer,
	WireApprovalRequestView,
	WireQuestionField,
} from '#sign-in-core/person-link/person-link-calls';

import {
	declineSecondFactor,
	loadApprovalBatch,
	loadPersonApprovals,
	maxPersonApprovalPages,
	personApprovalsFailureOf,
	type PersonApprovalsFailure,
	type PersonApprovalsLoad,
} from './person-approval-lists';

/**
 * The person's own approvals, read and decided over the person link (Central's
 * `listPersonApprovals`, `readPersonApproval` and `decidePersonApproval`). A decision is one tap:
 * central checks the `approval:decide` grant and asks for no second factor, so none is offered.
 */

export type PersonApprovalRead =
	| { readonly kind: 'visible'; readonly view: WireApprovalRequestView }
	/** Missing and hidden requests look the same. */
	| { readonly kind: 'not-visible' }
	| PersonApprovalsFailure;

/** One request's current view, checked to be the request that was asked for. */
export async function readPersonApprovalView(props: {
	readonly link: OrganizationAdminLink;
	readonly requestId: string;
}): Promise<PersonApprovalRead> {
	const read = await props.link.call(
		{ call: 'readPersonApproval', body: { requestId: props.requestId } },
		declineSecondFactor,
	);
	if (read.kind !== 'answered') return personApprovalsFailureOf(read);
	if (read.answer.kind === 'notVisible') return { kind: 'not-visible' };
	return read.answer.view.requestId === props.requestId
		? { kind: 'visible', view: read.answer.view }
		: { kind: 'unavailable' };
}

export {
	loadPersonApprovals,
	maxPersonApprovalPages,
	type PersonApprovalsFailure,
	type PersonApprovalsLoad,
};

interface WaitingApprovals {
	readonly kind: 'loaded';
	readonly views: readonly WireApprovalRequestView[];
	readonly requestIds: readonly string[];
	readonly hasMoreWaiting: boolean;
}

export type PersonApprovalsInboxLoad =
	| {
			readonly kind: 'loaded';
			/** Waiting requests first, then the rest of the history, each in central's order. */
			readonly views: readonly WireApprovalRequestView[];
			/** Central holds more waiting requests than the waiting listing reached. */
			readonly hasMoreWaiting: boolean;
			/** Central holds older history than the history listing reached. */
			readonly hasMoreHistory: boolean;
			readonly historyFailure?: PersonApprovalsFailure;
	  }
	| PersonApprovalsFailure;

/**
 * The `/approvals` inbox: the waiting requests, listed on their own so that newer ended requests
 * can never crowd them out of the page limit, then the history (`all`) without the requests the
 * waiting listing already found.
 */
export async function loadPersonApprovalsInbox(props: {
	readonly link: OrganizationAdminLink;
	readonly onWaiting?: (waiting: WaitingApprovals) => void;
}): Promise<PersonApprovalsInboxLoad> {
	const waiting = await loadApprovalBatch({ link: props.link, filter: 'waiting' });
	if (waiting.kind !== 'loaded') return waiting;
	const batch = {
		kind: 'loaded',
		views: waiting.views,
		hasMoreWaiting: waiting.hasMore,
	} satisfies Omit<WaitingApprovals, 'requestIds'>;
	props.onWaiting?.({ ...batch, requestIds: waiting.requestIds });
	const history = await loadPersonApprovals({
		link: props.link,
		filter: 'all',
		alreadyListed: new Set(waiting.requestIds),
	}).catch((): PersonApprovalsFailure => ({ kind: 'unavailable' }));
	if (history.kind !== 'loaded')
		return { ...batch, hasMoreHistory: false, historyFailure: history };
	return {
		...batch,
		views: [...waiting.views, ...history.views],
		hasMoreHistory: history.hasMore,
	};
}

/** Central's reply to one decision, or why none came back. */
export type PersonApprovalDecisionOutcome = ApprovalDecideReply | PersonApprovalsFailure;

/**
 * One decision. On `unavailable` the same request, with the same operation ID and answer, is safe
 * to repeat: central returns the retained result for 24 hours.
 */
export async function submitPersonApprovalDecision(props: {
	readonly link: OrganizationAdminLink;
	readonly requestId: string;
	readonly operationId: string;
	readonly answer: WireApprovalAnswer;
}): Promise<PersonApprovalDecisionOutcome> {
	const decided = await props.link.call(
		{
			call: 'decidePersonApproval',
			body: { requestId: props.requestId, operationId: props.operationId, answer: props.answer },
		},
		declineSecondFactor,
	);
	return decided.kind === 'answered' ? decided.answer : personApprovalsFailureOf(decided);
}

/**
 * What the page knows about a request from central's answer to its own decision, ahead of
 * central's next read of it. It only ever moves a waiting request on, so a read or a refresh that
 * central answered before the decision cannot bring the request back to waiting.
 */
export type PersonApprovalSettlement =
	/** Central saved this person's answer. */
	| { readonly kind: 'saved'; readonly answer: WireApprovalAnswer }
	/** An earlier decision won; central does not say what it was. */
	| { readonly kind: 'decided-elsewhere' }
	/** The request ended before the decision arrived. */
	| { readonly kind: 'ended' }
	/** The request is no longer visible to this person. */
	| { readonly kind: 'gone' };

/** The settlement central's answer to a decision establishes; null leaves the request open. */
export function settlementOfDecision(
	outcome: PersonApprovalDecisionOutcome,
): PersonApprovalSettlement | null {
	switch (outcome.kind) {
		case 'savedDecision':
			return { kind: 'saved', answer: outcome.decision.answer };
		case 'alreadyDecided':
			return { kind: 'decided-elsewhere' };
		case 'tooLate':
			return { kind: 'ended' };
		case 'notVisible':
			return { kind: 'gone' };
		case 'invalid':
		case 'operationConflict':
		case 'not-permitted':
		case 'unavailable':
			return null;
		default:
			return outcome satisfies never;
	}
}

/** Central's direct answer for a focused request; `view: null` means it is not visible. */
export interface FocusedApprovalRead {
	readonly requestId: string;
	readonly view: WireApprovalRequestView | null;
}

/**
 * The views the inbox shows. A direct read of the focused request is the authority: it replaces
 * any listing row for that request (or removes it when not visible) and comes first, and it shows
 * even when the listing itself failed. Null when there is nothing to show an inbox for.
 */
export function shownApprovalViews(props: {
	readonly listed: readonly WireApprovalRequestView[] | null;
	readonly focusedRead: FocusedApprovalRead | null;
	readonly settlements: ReadonlyMap<string, PersonApprovalSettlement>;
}): readonly WireApprovalRequestView[] | null {
	const { focusedRead } = props;
	const focusedView = focusedRead?.view ?? null;
	if (props.listed === null && focusedView === null) return null;
	const others = (props.listed ?? []).filter(
		(view) => focusedRead === null || view.requestId !== focusedRead.requestId,
	);
	const ordered = focusedView === null ? others : [focusedView, ...others];
	return ordered.filter((view) => props.settlements.get(view.requestId)?.kind !== 'gone');
}

const settledExpiresLabel = 'Ended';

function statusOfEffect(effect: 'allow' | 'decline' | 'abort' | undefined): ApprovalRequestStatus {
	return effect === 'decline' ? 'declined' : effect === 'abort' ? 'aborted' : 'decided';
}

type KnownApprovalView = Exclude<WireApprovalRequestView, { readonly kind: 'unknown' }>;

/** Decided by someone else, with the answer withheld from this reader. */
function decidedElsewhereRecord(record: ApprovalRequestRecord): ApprovalRequestRecord {
	return record.kind === 'providerQuestion'
		? { ...record, status: 'decided', answerWithheld: true, expiresLabel: settledExpiresLabel }
		: { ...record, status: 'decided', expiresLabel: settledExpiresLabel };
}

function savedRecord(
	record: ApprovalRequestRecord,
	answer: WireApprovalAnswer,
): ApprovalRequestRecord {
	switch (record.kind) {
		case 'providerApproval':
		case 'providerToolRequest': {
			if (answer.kind !== 'approval') return decidedElsewhereRecord(record);
			const effect = record.offer.options.find((option) => option.id === answer.optionId)?.effect;
			return {
				...record,
				chosenOptionId: answer.optionId,
				status: statusOfEffect(effect),
				expiresLabel: settledExpiresLabel,
			};
		}
		case 'providerQuestion':
			if (answer.kind !== 'question') return decidedElsewhereRecord(record);
			return {
				...record,
				status: answer.answer.kind === 'declined' ? 'declined' : 'decided',
				expiresLabel: settledExpiresLabel,
			};
		case 'unknownApproval':
			return decidedElsewhereRecord(record);
		default:
			return record satisfies never;
	}
}

/**
 * The inbox record once a settlement applies. Central's own ended view is the authority, so only
 * a record central still shows as waiting changes. A `gone` request is dropped by the caller.
 */
export function settleApprovalRecord(
	record: ApprovalRequestRecord,
	settlement: Exclude<PersonApprovalSettlement, { readonly kind: 'gone' }>,
): ApprovalRequestRecord {
	if (record.status !== 'waiting') return record;
	switch (settlement.kind) {
		case 'saved':
			return savedRecord(record, settlement.answer);
		case 'decided-elsewhere':
			return decidedElsewhereRecord(record);
		case 'ended':
			return { ...record, status: 'expired', expiresLabel: settledExpiresLabel };
		default:
			return settlement satisfies never;
	}
}

function nonEmpty(text: string | null): string | undefined {
	return text === null || text.trim().length === 0 ? undefined : text;
}

const minuteMs = 60_000;
const hourMs = 3_600_000;
const dayMs = 86_400_000;
const maxExpiryDaysMs = 90 * dayMs;

export function formatApprovalDeadline(deadline: string, nowMs: number): string {
	const remainingMs = Date.parse(deadline) - nowMs;
	if (!(remainingMs > 0)) return 'Deadline passed';
	if (remainingMs < hourMs) {
		return `Expires in ${String(Math.min(59, Math.ceil(remainingMs / minuteMs)))}m`;
	}
	if (remainingMs < dayMs) return `Expires in ${String(Math.floor(remainingMs / hourMs))}h`;
	if (remainingMs <= maxExpiryDaysMs) {
		return `Expires in ${String(Math.floor(remainingMs / dayMs))}d`;
	}
	return 'Expires in over 90 days';
}

function mapQuestionField(field: WireQuestionField): QuestionField {
	const label = nonEmpty(field.label) ?? `Field ${String(field.fieldId)}`;
	const description = nonEmpty(field.description);
	const base = {
		fieldId: field.fieldId,
		label,
		required: field.required,
		...(description === undefined ? {} : { description }),
	};
	const choiceLabel = (option: { readonly optionId: number; readonly label: string }): string =>
		nonEmpty(option.label) ?? `Option ${String(option.optionId)}`;
	switch (field.kind) {
		case 'text':
		case 'number':
		case 'boolean':
			return { kind: field.kind, ...base };
		case 'singleChoice':
			return {
				kind: 'singleChoice',
				...base,
				options: field.options.map((option) => ({
					optionId: option.optionId,
					label: choiceLabel(option),
				})),
			};
		case 'multiChoice':
			return {
				kind: 'multiChoice',
				...base,
				options: field.selection.options.map((option) => ({
					optionId: option.optionId,
					label: choiceLabel(option),
				})),
				...(field.selection.min === null ? {} : { min: field.selection.min }),
				...(field.selection.max === null ? {} : { max: field.selection.max }),
			};
		default:
			return field satisfies never;
	}
}

type ProviderStandingEnding = Extract<
	Extract<KnownApprovalView['state'], { readonly kind: 'ended' }>['ending'],
	{ readonly kind: 'standing' }
>['ending'];

function standingStatus(ending: ProviderStandingEnding): ApprovalRequestStatus {
	switch (ending.kind) {
		case 'decided':
			return 'decided';
		case 'cancelled':
			return 'cancelled';
		case 'timedOut':
			return 'timedOut';
		default:
			return ending satisfies never;
	}
}

type WireOptionApprovalView = Extract<
	WireApprovalRequestView,
	{ readonly kind: 'providerApproval' | 'providerToolRequest' }
>;

/** What an approval and a tool request share: their options, and how the request stands. */
function mapOptionApproval(
	view: WireOptionApprovalView,
	expiresLabel: string,
): Pick<ApprovalRequestRecord, 'requestId' | 'expiresLabel' | 'status'> & {
	readonly sessionId: string;
	readonly decidedAt?: string;
	readonly chosenOptionId?: number;
	readonly decidedByLease?: DecidedByLease;
} {
	const shared = { requestId: view.requestId, sessionId: view.sessionId, expiresLabel };
	if (view.state.kind !== 'ended') return { ...shared, status: 'waiting' };
	const { ending, endedAt } = view.state;
	const by =
		ending.kind === 'giver'
			? ending.decision.by
			: ending.ending.kind === 'decided'
				? ending.ending.by
				: undefined;
	const decided =
		by?.kind === 'approvalLease'
			? {
					...shared,
					decidedAt: endedAt,
					decidedByLease: {
						approvalGrantLeaseId: by.approvalGrantLeaseId,
						issuerPersonId: by.issuerPersonId,
						targetKind: by.targetKind,
					},
				}
			: { ...shared, decidedAt: endedAt };
	if (ending.kind === 'standing') return { ...decided, status: standingStatus(ending.ending) };
	const chosenOptionId = ending.decision.answer;
	const chosen = view.offer.options.find((option) => option.id === chosenOptionId);
	return { ...decided, status: statusOfEffect(chosen?.effect), chosenOptionId };
}

function mapOfferedOptions(options: WireOptionApprovalView['offer']['options']): OfferedOption[] {
	return options.map((option) => ({
		...option,
		label: nonEmpty(option.label) ?? `Option ${String(option.id)}`,
	}));
}

/**
 * The inbox record for one of central's views. Central's Release 1 view carries no workspace,
 * origin or machine, so the record carries no provenance rather than an invented one.
 */
export function mapWireRequestViewToApprovalRecord(
	view: WireApprovalRequestView,
	nowMs: number,
): ApprovalRequestRecord {
	const expiresLabel =
		view.state.kind === 'ended'
			? 'Ended'
			: view.window === null
				? 'Expiry unknown'
				: formatApprovalDeadline(view.window.deadline, nowMs);
	switch (view.kind) {
		case 'providerApproval': {
			const description = nonEmpty(view.offer.description);
			const subject = nonEmpty(view.offer.subject);
			return {
				...mapOptionApproval(view, expiresLabel),
				kind: 'providerApproval',
				offer: {
					title: nonEmpty(view.offer.title) ?? 'Approval request',
					...(description === undefined ? {} : { description }),
					...(subject === undefined ? {} : { subject }),
					options: mapOfferedOptions(view.offer.options),
				},
			};
		}
		case 'providerToolRequest':
			// The agent's own words, blank or not, are what the person decides on: only a missing
			// button label is filled in.
			return {
				...mapOptionApproval(view, expiresLabel),
				kind: 'providerToolRequest',
				offer: { ...view.offer, options: mapOfferedOptions(view.offer.options) },
			};
		case 'unknown':
			return {
				kind: 'unknownApproval',
				rawKind: view.rawKind,
				requestId: view.requestId,
				expiresLabel,
				status: view.state.kind === 'ended' ? 'decided' : 'waiting',
				...(view.sessionId === null ? {} : { sessionId: view.sessionId }),
				...(view.state.kind === 'ended' && view.state.endedAt !== null
					? { decidedAt: view.state.endedAt }
					: {}),
			};
		case 'providerQuestion': {
			let status: ApprovalRequestStatus = 'waiting';
			// Another destination's decision is shown only as decided: central withholds its answer.
			let answerWithheld = false;
			if (view.state.kind === 'ended') {
				const ending = view.state.ending;
				answerWithheld = ending.kind === 'standing' && ending.ending.kind === 'decided';
				status =
					ending.kind === 'standing'
						? standingStatus(ending.ending)
						: ending.decision.answer.kind === 'declined'
							? 'declined'
							: 'decided';
			}
			return {
				kind: 'providerQuestion',
				requestId: view.requestId,
				sessionId: view.sessionId,
				expiresLabel,
				...(view.state.kind === 'ended' ? { decidedAt: view.state.endedAt } : {}),
				status,
				...(answerWithheld ? { answerWithheld: true } : {}),
				offer: {
					prompt: nonEmpty(view.offer.prompt) ?? 'Question',
					fields: view.offer.fields.map(mapQuestionField),
				},
			};
		}
		default:
			return view satisfies never;
	}
}

/**
 * The wire answer for the inbox's decision on this view, or `null` when central offers no such
 * answer: abort (central's person decisions have none), another request kind, an option it did
 * not offer, or a question answer that is incomplete, not in central's spelling or longer than
 * central reads.
 */
export function mapM2DecideAnswerToWireAnswer(
	answer: M2DecideAnswer,
	view: WireApprovalRequestView,
): WireApprovalAnswer | null {
	switch (answer.kind) {
		case 'providerApproval':
		case 'providerToolRequest':
			return view.kind === answer.kind &&
				view.offer.options.some((option) => option.id === answer.optionId)
				? { kind: 'approval', optionId: answer.optionId }
				: null;
		case 'providerQuestion': {
			if (view.kind !== 'providerQuestion') return null;
			if (answer.decision !== 'submit')
				return answer.decision === 'decline'
					? { kind: 'question', answer: { kind: 'declined' } }
					: null;
			const offeredIds = new Set(view.offer.fields.map((field) => String(field.fieldId)));
			if (Object.keys(answer.values).some((fieldId) => !offeredIds.has(fieldId))) return null;
			const encoded = encodeQuestionAnswer(view.offer.fields.map(mapQuestionField), answer.values);
			return encoded.complete && questionAnswerExcessBytes(encoded.answer) === 0
				? { kind: 'question', answer: encoded.answer }
				: null;
		}
		default:
			return answer satisfies never;
	}
}
