import {
	isQuestionNumberSpelling,
	readMultiChoiceAnswer,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
	type M2DecideAnswer,
	type QuestionField,
} from '@agent-collaboration/switchboard-auth-ui';

import type {
	ConfirmSecondFactor,
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	ApprovalDecideReply,
	PersonLinkCallName,
	WireApprovalAnswer,
	WireApprovalRequestView,
	WireQuestionAnswerValue,
	WireQuestionField,
} from '#sign-in-core/person-link/person-link-calls';

/**
 * The person's own approvals, read and decided over the person link (Central's
 * `listPersonApprovals`, `readPersonApproval` and `decidePersonApproval`). A decision is one tap:
 * central checks the `approval:decide` grant and asks for no second factor, so none is offered.
 */

/** Upper bound on list pages per load: central pages up to 100 requests, newest first. */
export const maxPersonApprovalPages = 5;

/** Central never asks a person decision for a second factor; if it did, the answer is no. */
const declineSecondFactor: ConfirmSecondFactor = async (): Promise<boolean> => false;

/** Why no answer came back: the grant is missing, or the same call is safe to repeat. */
export type PersonApprovalsFailure =
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'unavailable' };

function failureOf<Name extends PersonLinkCallName>(
	outcome: Exclude<OrganizationAdminCallOutcome<Name>, { readonly kind: 'answered' }>,
): PersonApprovalsFailure {
	return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
		? { kind: 'not-permitted' }
		: { kind: 'unavailable' };
}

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
	if (read.kind !== 'answered') return failureOf(read);
	if (read.answer.kind === 'notVisible') return { kind: 'not-visible' };
	return read.answer.view.requestId === props.requestId
		? { kind: 'visible', view: read.answer.view }
		: { kind: 'unavailable' };
}

/**
 * The request IDs one listing found, in central's order, and whether central still offered another
 * page when the listing stopped at `maxPersonApprovalPages`.
 */
type PersonApprovalListing =
	| {
			readonly kind: 'listed';
			readonly requestIds: readonly string[];
			readonly hasMore: boolean;
	  }
	| PersonApprovalsFailure;

/**
 * Lists one filter page by page (at most `maxPersonApprovalPages`), keeping each request ID once
 * and leaving out those in `alreadyListed`. Central has more when the last page allowed still named
 * a fresh cursor; a `null` or repeated cursor means the listing is complete.
 */
async function listPersonApprovalRequestIds(props: {
	readonly link: OrganizationAdminLink;
	readonly filter: 'waiting' | 'all';
	readonly alreadyListed: ReadonlySet<string>;
}): Promise<PersonApprovalListing> {
	const requestIds: string[] = [];
	const seen = new Set<string>(props.alreadyListed);
	let cursor: string | undefined;
	let complete = false;
	for (let page = 0; page < maxPersonApprovalPages; page += 1) {
		const listed: OrganizationAdminCallOutcome<'listPersonApprovals'> = await props.link.call(
			{
				call: 'listPersonApprovals',
				body: cursor === undefined ? { filter: props.filter } : { filter: props.filter, cursor },
			},
			declineSecondFactor,
		);
		if (listed.kind !== 'answered') return failureOf(listed);
		for (const item of listed.answer.items) {
			if (seen.has(item.requestId)) continue;
			seen.add(item.requestId);
			requestIds.push(item.requestId);
		}
		const next: string | null = listed.answer.next;
		if (next === null || next === cursor) {
			complete = true;
			break;
		}
		cursor = next;
	}
	return { kind: 'listed', requestIds, hasMore: !complete };
}

/**
 * Reads each listed request's offer and state, in the order given. A request that became invisible
 * between list and read is skipped; any refusal or lost link ends the reads at once.
 */
async function readPersonApprovalViews(props: {
	readonly link: OrganizationAdminLink;
	readonly requestIds: readonly string[];
}): Promise<
	| { readonly kind: 'read'; readonly views: readonly WireApprovalRequestView[] }
	| PersonApprovalsFailure
> {
	const views: WireApprovalRequestView[] = [];
	for (const requestId of props.requestIds) {
		const read = await readPersonApprovalView({ link: props.link, requestId });
		if (read.kind === 'visible') views.push(read.view);
		else if (read.kind !== 'not-visible') return read;
	}
	return { kind: 'read', views };
}

export type PersonApprovalsLoad =
	| {
			readonly kind: 'loaded';
			readonly views: readonly WireApprovalRequestView[];
			/** Central still offered another page after `maxPersonApprovalPages`. */
			readonly hasMore: boolean;
	  }
	| PersonApprovalsFailure;

/**
 * Lists the person's approvals for one filter page by page (at most `maxPersonApprovalPages`),
 * then reads each one's offer and state. A request that became invisible between list and read is
 * skipped; any refusal or lost link ends the load at once.
 */
export async function loadPersonApprovals(props: {
	readonly link: OrganizationAdminLink;
	readonly filter: 'waiting' | 'all';
}): Promise<PersonApprovalsLoad> {
	const listing = await listPersonApprovalRequestIds({
		link: props.link,
		filter: props.filter,
		alreadyListed: new Set(),
	});
	if (listing.kind !== 'listed') return listing;
	const read = await readPersonApprovalViews({ link: props.link, requestIds: listing.requestIds });
	if (read.kind !== 'read') return read;
	return { kind: 'loaded', views: read.views, hasMore: listing.hasMore };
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
	  }
	| PersonApprovalsFailure;

/**
 * The `/approvals` inbox: the waiting requests, listed on their own so that newer ended requests
 * can never crowd them out of the page limit, then the history (`all`) without the requests the
 * waiting listing already found. Each request is read once.
 */
export async function loadPersonApprovalsInbox(props: {
	readonly link: OrganizationAdminLink;
}): Promise<PersonApprovalsInboxLoad> {
	const waiting = await listPersonApprovalRequestIds({
		link: props.link,
		filter: 'waiting',
		alreadyListed: new Set(),
	});
	if (waiting.kind !== 'listed') return waiting;
	const history = await listPersonApprovalRequestIds({
		link: props.link,
		filter: 'all',
		alreadyListed: new Set(waiting.requestIds),
	});
	if (history.kind !== 'listed') return history;
	const read = await readPersonApprovalViews({
		link: props.link,
		requestIds: [...waiting.requestIds, ...history.requestIds],
	});
	if (read.kind !== 'read') return read;
	return {
		kind: 'loaded',
		views: read.views,
		hasMoreWaiting: waiting.hasMore,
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
	return decided.kind === 'answered' ? decided.answer : failureOf(decided);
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
		case 'providerApproval': {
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
		case 'unprovenCall':
			if (answer.kind !== 'unprovenCall') return decidedElsewhereRecord(record);
			return {
				...record,
				decision: answer.decision,
				status: answer.decision === 'allow' ? 'decided' : 'declined',
				expiresLabel: settledExpiresLabel,
			};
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

function formatExpiresLabel(view: WireApprovalRequestView, nowMs: number): string {
	if (view.state.kind === 'ended') return 'Ended';
	const remainingMs = Date.parse(view.window.deadline) - nowMs;
	if (!(remainingMs > 0)) return 'Deadline passed';
	if (remainingMs < hourMs) {
		return `Expires in ${String(Math.min(59, Math.ceil(remainingMs / minuteMs)))}m`;
	}
	if (remainingMs < dayMs) return `Expires in ${String(Math.floor(remainingMs / hourMs))}h`;
	if (remainingMs <= maxExpiryDaysMs) {
		return `Expires in ${String(Math.floor(remainingMs / dayMs))}d`;
	}
	return 'Expires in >90d';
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
	Extract<WireApprovalRequestView['state'], { readonly kind: 'ended' }>['ending'],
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

/**
 * The inbox record for one of central's views. Central's Release 1 view carries no workspace,
 * origin or machine, so the record carries no provenance rather than an invented one.
 */
export function mapWireRequestViewToApprovalRecord(
	view: WireApprovalRequestView,
	nowMs: number,
): ApprovalRequestRecord {
	const expiresLabel = formatExpiresLabel(view, nowMs);
	switch (view.kind) {
		case 'providerApproval': {
			const options = view.offer.options.map((option) => ({
				id: option.id,
				label: nonEmpty(option.label) ?? `Option ${String(option.id)}`,
				effect: option.effect,
				lasts: option.lasts,
			}));
			let status: ApprovalRequestStatus = 'waiting';
			let chosenOptionId: number | undefined;
			if (view.state.kind === 'ended') {
				const ending = view.state.ending;
				if (ending.kind === 'standing') status = standingStatus(ending.ending);
				else {
					chosenOptionId = ending.decision.answer;
					status = statusOfEffect(options.find((option) => option.id === chosenOptionId)?.effect);
				}
			}
			const description = nonEmpty(view.offer.description);
			const subject = nonEmpty(view.offer.subject);
			return {
				kind: 'providerApproval',
				requestId: view.requestId,
				expiresLabel,
				status,
				...(chosenOptionId === undefined ? {} : { chosenOptionId }),
				offer: {
					title: nonEmpty(view.offer.title) ?? 'Approval request',
					...(description === undefined ? {} : { description }),
					...(subject === undefined ? {} : { subject }),
					options,
				},
			};
		}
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
				expiresLabel,
				status,
				...(answerWithheld ? { answerWithheld: true } : {}),
				offer: {
					prompt: nonEmpty(view.offer.prompt) ?? 'Question',
					fields: view.offer.fields.map(mapQuestionField),
				},
			};
		}
		case 'unprovenCall': {
			let status: ApprovalRequestStatus = 'waiting';
			let decision: 'allow' | 'decline' | undefined;
			if (view.state.kind === 'ended') {
				const ending = view.state.ending;
				switch (ending.kind) {
					case 'giver':
						decision = ending.decision;
						status = ending.decision === 'allow' ? 'decided' : 'declined';
						break;
					case 'decided':
						status = 'decided';
						break;
					case 'cancelled':
						status = 'cancelled';
						break;
					case 'timedOut':
						status = 'timedOut';
						break;
					default:
						return ending satisfies never;
				}
			}
			return {
				kind: 'unprovenCall',
				requestId: view.requestId,
				expiresLabel,
				status,
				...(decision === undefined ? {} : { decision }),
				offer: { operation: view.offer.operation },
			};
		}
		default:
			return view satisfies never;
	}
}

type WireQuestionFieldAnswer = {
	readonly fieldId: number;
	readonly value: WireQuestionAnswerValue;
};

/** One field's answer value, `undefined` when unanswered, or `null` when it cannot be sent. */
function mapQuestionFieldValue(
	field: WireQuestionField,
	raw: string | undefined,
): WireQuestionAnswerValue | undefined | null {
	if (raw === undefined) return undefined;
	switch (field.kind) {
		case 'text':
			return raw.trim().length === 0 ? undefined : { kind: 'text', value: raw };
		case 'number': {
			const spelling = raw.trim();
			if (spelling.length === 0) return undefined;
			return isQuestionNumberSpelling(spelling) ? { kind: 'number', value: spelling } : null;
		}
		case 'boolean':
			if (raw === 'true') return { kind: 'boolean', value: true };
			return raw === 'false' ? { kind: 'boolean', value: false } : null;
		case 'singleChoice': {
			const optionId = Number(raw);
			return field.options.some((option) => option.optionId === optionId)
				? { kind: 'selectedOptions', selectedOptionIds: [optionId] }
				: null;
		}
		case 'multiChoice': {
			const selected = readMultiChoiceAnswer(raw);
			if (selected.length === 0) return undefined;
			const offered = field.selection.options.map((option) => option.optionId);
			const distinct = new Set(selected).size === selected.length;
			const min = field.selection.min ?? 0;
			const max = field.selection.max ?? offered.length;
			return distinct &&
				selected.every((optionId) => offered.includes(optionId)) &&
				selected.length >= min &&
				selected.length <= max
				? { kind: 'selectedOptions', selectedOptionIds: [...selected] }
				: null;
		}
		default:
			return field satisfies never;
	}
}

/**
 * The wire answer for the inbox's decision on this view, or `null` when central offers no such
 * answer: abort (central's person decisions have none), another request kind, an option it did
 * not offer, or a question answer that is incomplete or not in central's spelling.
 */
export function mapM2DecideAnswerToWireAnswer(
	answer: M2DecideAnswer,
	view: WireApprovalRequestView,
): WireApprovalAnswer | null {
	switch (answer.kind) {
		case 'providerApproval':
			return view.kind === 'providerApproval' &&
				view.offer.options.some((option) => option.id === answer.optionId)
				? { kind: 'approval', optionId: answer.optionId }
				: null;
		case 'unprovenCall':
			return view.kind === 'unprovenCall' && answer.decision !== 'abort'
				? { kind: 'unprovenCall', decision: answer.decision }
				: null;
		case 'providerQuestion': {
			if (view.kind !== 'providerQuestion') return null;
			if (answer.decision !== 'submit')
				return answer.decision === 'decline'
					? { kind: 'question', answer: { kind: 'declined' } }
					: null;
			const offeredIds = new Set(view.offer.fields.map((field) => String(field.fieldId)));
			if (Object.keys(answer.values).some((fieldId) => !offeredIds.has(fieldId))) return null;
			const fields: WireQuestionFieldAnswer[] = [];
			for (const field of view.offer.fields) {
				const value = mapQuestionFieldValue(field, answer.values[String(field.fieldId)]);
				if (value === null) return null;
				if (value === undefined) {
					if (field.required) return null;
					continue;
				}
				fields.push({ fieldId: field.fieldId, value });
			}
			return { kind: 'question', answer: { kind: 'answered', fields } };
		}
		default:
			return answer satisfies never;
	}
}
