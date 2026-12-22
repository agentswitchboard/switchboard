/** @jsxImportSource react */
import {
	PeoplePanel,
	type MemberRemovalState,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { useRef, useState, useCallback, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { z } from 'zod';

import {
	organizationPeopleListReplySchema,
	organizationPeopleListRequestSchema,
	organizationPersonLookupReplySchema,
	organizationPersonLookupRequestSchema,
	PEOPLE_PAGE_SIZE,
	type OrganizationPeopleListRequest,
	type OrganizationPersonLookupRequest,
} from '#sign-in-core/contracts/organization-membership';
import {
	peopleChangeEndingWords,
	usePeopleChangeStepUp,
	type OrganizationPeopleManagement,
	type PeopleChangeEnding,
} from '#sign-in-core/pages/islands/organization-people-management';
import { createRequestLifecycle } from '#sign-in-core/pages/islands/request-lifecycle-transitions';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { usePublishedValue, createIslandStore } from './island-subscriptions';

const listRequestSchema = organizationPeopleListRequestSchema.extend({
	knownTotal: z.number().int().nonnegative().nullable(),
});
const listReplySchema = z.discriminatedUnion('kind', [
	organizationPeopleListReplySchema.options[0].extend({
		offset: organizationPeopleListRequestSchema.shape.offset,
	}),
	organizationPeopleListReplySchema.options[1],
	organizationPeopleListReplySchema.options[2],
]);
const listLifecycle = createRequestLifecycle(listRequestSchema, listReplySchema);
const lookupLifecycle = createRequestLifecycle(
	organizationPersonLookupRequestSchema,
	organizationPersonLookupReplySchema,
);
type ListState = z.infer<typeof listLifecycle.stateSchema>;
type ListEvent = z.infer<typeof listLifecycle.eventSchema>;
type LookupState = z.infer<typeof lookupLifecycle.stateSchema>;
type LookupEvent = z.infer<typeof lookupLifecycle.eventSchema>;

const inviteEmailSchema = organizationPersonLookupRequestSchema.shape.email;

export interface OrganizationPeopleTransport {
	readonly list: (request: OrganizationPeopleListRequest) => Promise<unknown>;
	readonly lookup: (request: OrganizationPersonLookupRequest) => Promise<unknown>;
	/** Inviting and removing people; without it the page only reads. */
	readonly management?: OrganizationPeopleManagement;
}

function lookupMessage(state: LookupState): string {
	switch (state.kind) {
		case 'idle':
		case 'disposed':
			return '';
		case 'invalid':
			return 'Enter a valid email.';
		case 'pending':
			return 'Looking up…';
		case 'refused':
			return 'Lookup refused.';
		case 'unavailable':
			return 'Lookup unavailable. Try again.';
		case 'answered':
			switch (state.reply.kind) {
				case 'member':
					return `Member · ${state.reply.role === 'owner' ? 'Owner' : 'Member'}`;
				case 'invited':
					return 'Invited';
				case 'not-member':
					return 'Not a member';
				case 'refused':
				case 'unavailable':
					return '';
				default:
					return state.reply satisfies never;
			}
		default:
			return state satisfies never;
	}
}

interface PeopleReplyDecision {
	readonly operation: 'lookup' | 'list';
	readonly generation: number;
	readonly outcome: 'applied' | 'discarded-as-stale';
}

function useCommittedPeopleReplyDecisions(): (decision: PeopleReplyDecision) => void {
	const pending = useRef<{ readonly sequence: number; readonly decision: PeopleReplyDecision }[]>(
		[],
	);
	const nextSequence = useRef(0);
	const [committedThrough, renderDecision] = useState(0);
	const markCommitted = useCallback((through: number): void => {
		const firstUncommitted = pending.current.findIndex(({ sequence }) => sequence > through);
		const committedCount = firstUncommitted === -1 ? pending.current.length : firstUncommitted;
		for (const { decision } of pending.current.splice(0, committedCount)) {
			if (typeof performance.mark !== 'function') continue;
			const name = `organization-people:${decision.operation}-handled`;
			performance.clearMarks(name);
			performance.mark(name, {
				detail: { generation: decision.generation, outcome: decision.outcome },
			});
		}
	}, []);
	usePublishedValue(committedThrough, markCommitted);
	return useCallback((decision: PeopleReplyDecision): void => {
		const sequence = ++nextSequence.current;
		pending.current.push({ sequence, decision });
		renderDecision(sequence);
	}, []);
}

function OrganizationPeopleContent(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly transport: OrganizationPeopleTransport;
	readonly refreshSlot?: HTMLDivElement | null;
	readonly phoneRefreshSlot?: HTMLDivElement | null;
}): ReactElement {
	const [people] = useState(() => {
		const result = listLifecycle.transition(
			{ kind: 'idle', generation: 0 },
			{
				kind: 'submit-valid',
				request: listRequestSchema.parse({
					organizationId: props.organizationId,
					offset: 0,
					knownTotal: null,
				}),
			},
			{},
		);
		if (result.kind === 'refused') throw new Error('Initial people-list request was refused');
		return createIslandStore<{ list: ListState; lookup: LookupState }>({
			list: result.state,
			lookup: { kind: 'idle', generation: 0 },
		});
	});
	const mounted = useRef(false);
	const [email, setEmail] = useState('');
	const [inviteEmail, setInviteEmail] = useState('');
	const [inviteSending, setInviteSending] = useState(false);
	const [inviteInvalid, setInviteInvalid] = useState(false);
	const [inviteResult, setInviteResult] = useState<{
		readonly tone: 'positive' | 'destructive';
		readonly message: string;
	} | null>(null);
	const { management } = props.transport;
	const { runChange, stepUp } = usePeopleChangeStepUp(management);
	const [removal, setRemoval] = useState<MemberRemovalState>({ kind: 'idle' });
	const [removed, setRemoved] = useState<{
		readonly ending: PeopleChangeEnding;
		readonly words: string;
	} | null>(null);
	const recordDecision = useCommittedPeopleReplyDecisions();

	const applyList = useCallback(
		(event: ListEvent): ListState | null => {
			if (!mounted.current) return null;
			const snapshot = people.getSnapshot();
			const result = listLifecycle.transition(snapshot.list, event, {});
			if (result.kind === 'refused') {
				if (event.kind === 'reply' && result.reason === 'stale')
					recordDecision({
						operation: 'list',
						generation: event.generation,
						outcome: 'discarded-as-stale',
					});
				return null;
			}
			people.publish({ ...snapshot, list: result.state });
			if (event.kind === 'reply')
				recordDecision({ operation: 'list', generation: event.generation, outcome: 'applied' });
			return result.state;
		},
		[recordDecision, people],
	);

	const applyLookup = useCallback(
		(event: LookupEvent): LookupState | null => {
			if (!mounted.current) return null;
			const snapshot = people.getSnapshot();
			const result = lookupLifecycle.transition(snapshot.lookup, event, {});
			if (result.kind === 'refused') {
				if (event.kind === 'reply' && result.reason === 'stale')
					recordDecision({
						operation: 'lookup',
						generation: event.generation,
						outcome: 'discarded-as-stale',
					});
				return null;
			}
			people.publish({ ...snapshot, lookup: result.state });
			if (event.kind === 'reply')
				recordDecision({ operation: 'lookup', generation: event.generation, outcome: 'applied' });
			return result.state;
		},
		[recordDecision, people],
	);

	const readList = useCallback(
		async (pending: ListState): Promise<void> => {
			if (pending.kind !== 'pending') return;
			try {
				const reply = organizationPeopleListReplySchema.parse(
					await props.transport.list({
						organizationId: pending.request.organizationId,
						offset: pending.request.offset,
					}),
				);
				applyList({
					kind: 'reply',
					generation: pending.generation,
					reply: reply.kind === 'available' ? { ...reply, offset: pending.request.offset } : reply,
				});
			} catch {
				applyList({ kind: 'failed', generation: pending.generation });
			}
		},
		[props.transport, applyList],
	);

	function navigate(offset: number, knownTotal: number | null): void {
		const pending = applyList({
			kind: 'navigated',
			request: listRequestSchema.parse({
				organizationId: props.organizationId,
				offset,
				knownTotal,
			}),
		});
		if (pending !== null) void readList(pending);
	}

	async function readLookup(pending: LookupState): Promise<void> {
		if (pending.kind !== 'pending') return;
		try {
			const reply = organizationPersonLookupReplySchema.parse(
				await props.transport.lookup(pending.request),
			);
			applyLookup({ kind: 'reply', generation: pending.generation, reply });
		} catch {
			applyLookup({ kind: 'failed', generation: pending.generation });
		}
	}

	function submitLookup(nextEmail: string): void {
		const request = organizationPersonLookupRequestSchema.safeParse({
			organizationId: props.organizationId,
			email: nextEmail,
		});
		const pending = applyLookup(
			request.success
				? { kind: 'submit-valid', request: request.data }
				: { kind: 'submit-invalid' },
		);
		if (pending !== null) void readLookup(pending);
	}

	function pickEmail(nextEmail: string): void {
		setEmail(nextEmail);
		applyLookup({ kind: 'edited' });
		submitLookup(nextEmail);
	}

	function rereadPage(): void {
		const shown = people.getSnapshot().list;
		const shownOffset =
			shown.kind === 'pending'
				? shown.request.offset
				: shown.kind === 'answered' && shown.reply.kind === 'available'
					? shown.reply.offset
					: 0;
		navigate(shownOffset, null);
	}

	async function handleRemoveMember(memberEmail: string): Promise<void> {
		if (management === undefined || removal.kind === 'removing') return;
		setRemoval({ kind: 'removing', email: memberEmail });
		setRemoved(null);
		const ending = await runChange(() =>
			management.removeMember({
				organizationId: props.organizationId,
				memberIdOrEmail: memberEmail,
			}),
		);
		if (!mounted.current) return;
		setRemoval({ kind: 'idle' });
		setRemoved({ ending, words: peopleChangeEndingWords(ending, `${memberEmail} was removed.`) });
		if (ending.kind === 'done') rereadPage();
	}

	async function handleInviteSubmit(): Promise<void> {
		if (management === undefined || inviteSending) return;
		const parsed = inviteEmailSchema.safeParse(inviteEmail);
		setInviteResult(null);
		if (!parsed.success) {
			setInviteInvalid(true);
			return;
		}
		setInviteInvalid(false);
		setInviteSending(true);
		const ending = await runChange(() =>
			management.invite({
				organizationId: props.organizationId,
				email: parsed.data,
				role: 'member',
			}),
		);
		if (!mounted.current) return;
		setInviteSending(false);
		setInviteResult({
			tone: ending.kind === 'done' ? 'positive' : 'destructive',
			message: peopleChangeEndingWords(ending, `Invitation sent to ${parsed.data}.`),
		});
		if (ending.kind === 'done') {
			setInviteEmail('');
			rereadPage();
		}
	}

	const subscribePeople = useCallback(
		(notify: () => void) => {
			mounted.current = true;
			const unsubscribe = people.subscribe(notify);
			void readList(people.getSnapshot().list);
			return () => {
				mounted.current = false;
				unsubscribe();
				// Ignore late replies immediately. A replay may still reclaim both machines.
				queueMicrotask(() => {
					if (mounted.current) return;
					const { list, lookup } = people.getSnapshot();
					const retiredList = listLifecycle.transition(list, { kind: 'unmounted' }, {});
					const retiredLookup = lookupLifecycle.transition(lookup, { kind: 'unmounted' }, {});
					if (retiredList.kind === 'next' && retiredLookup.kind === 'next')
						people.publish({ list: retiredList.state, lookup: retiredLookup.state });
				});
			};
		},
		[people, readList],
	);
	const { list, lookup } = useSyncExternalStore(
		subscribePeople,
		people.getSnapshot,
		people.getSnapshot,
	);

	const page = list.kind === 'answered' && list.reply.kind === 'available' ? list.reply : null;
	const offset = list.kind === 'pending' ? list.request.offset : (page?.offset ?? 0);
	const knownTotal =
		list.kind === 'pending' ? list.request.knownTotal : (page?.memberTotal ?? null);
	const nextOffset =
		page?.nextOffset ??
		(knownTotal !== null && offset + PEOPLE_PAGE_SIZE < knownTotal
			? offset + PEOPLE_PAGE_SIZE
			: null);
	const membersErrorMessage =
		list.kind === 'refused'
			? 'Switchboard could not show this list. Check your organization access.'
			: list.kind === 'unavailable'
				? 'People list unavailable. Try again.'
				: null;

	return (
		<>
			{props.refreshSlot
				? createPortal(
						<TopbarRefreshButton refreshing={list.kind === 'pending'} onRefresh={rereadPage} />,
						props.refreshSlot,
					)
				: null}
			{props.phoneRefreshSlot
				? createPortal(
						<TopbarRefreshButton
							iconOnly
							refreshing={list.kind === 'pending'}
							onRefresh={rereadPage}
						/>,
						props.phoneRefreshSlot,
					)
				: null}
			<PeoplePanel
				onRetryMembers={rereadPage}
				onRetryInvitations={rereadPage}
				organizationName={props.organizationName}
				membersLoading={list.kind === 'pending'}
				membersErrorMessage={membersErrorMessage}
				members={(page?.members ?? []).map((member) => ({
					id: member.email,
					name: member.name,
					email: member.email,
					roleLabel: member.role === 'owner' ? 'Owner' : 'Member',
					removable: management !== undefined && member.role === 'member',
				}))}
				memberTotal={page?.memberTotal ?? null}
				invitations={(page?.invitations ?? []).map((invitation) => ({
					email: invitation.email,
					roleLabel: invitation.role === 'owner' ? 'Owner' : 'Member',
				}))}
				invitationsUnavailable={list.kind !== 'pending' && page === null}
				pagination={{
					pageNumber: Math.floor(offset / PEOPLE_PAGE_SIZE) + 1,
					canPrevious: offset > 0,
					canNext: nextOffset !== null,
					onPrevious: (): void => {
						navigate(Math.max(0, offset - PEOPLE_PAGE_SIZE), knownTotal);
					},
					onNext: (): void => {
						if (nextOffset !== null) navigate(nextOffset, knownTotal);
					},
				}}
				lookup={{
					email,
					invalid: lookup.kind === 'invalid',
					pending: lookup.kind === 'pending',
					resultMessage: lookupMessage(lookup),
					onEmailChange: (next): void => {
						setEmail(next);
						applyLookup({ kind: 'edited' });
					},
					onSubmit: (): void => {
						submitLookup(email);
					},
				}}
				onLookupEmail={pickEmail}
				removal={removal}
				removeStatus={
					removed === null
						? null
						: {
								tone: removed.ending.kind === 'done' ? 'positive' : 'destructive',
								message: removed.words,
							}
				}
				onConfirmRemoveMember={(memberEmail): void => {
					void handleRemoveMember(memberEmail);
				}}
				stepUpSlot={stepUp}
				{...(management === undefined
					? {}
					: {
							invite: {
								email: inviteEmail,
								sending: inviteSending,
								invalid: inviteInvalid,
								status: inviteResult,
								onEmailChange: (next): void => {
									setInviteEmail(next);
									setInviteInvalid(false);
								},
								onSubmit: (): void => {
									void handleInviteSubmit();
								},
							},
						})}
			/>
		</>
	);
}

/** A different organization gets fresh instances; cleanup disposes the old ones. */
export function OrganizationPeople(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly transport: OrganizationPeopleTransport;
	readonly refreshSlot?: HTMLDivElement | null;
	readonly phoneRefreshSlot?: HTMLDivElement | null;
}): ReactElement {
	return <OrganizationPeopleContent key={props.organizationId} {...props} />;
}
