/** @jsxImportSource react */
import {
	Button,
	Field,
	FieldDescription,
	FieldLabel,
	InputGroup,
	InputGroupInput,
	Spinner,
} from '@agent-collaboration/tool-access-ui/server';
import { UserMinus } from 'lucide-react';
import * as React from 'react';
import { z } from 'zod';

import { organizationPersonLookupRequestSchema } from '#sign-in-core/contracts/organization-membership';
import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';
import { StepUpConfirmation } from '#sign-in-core/pages/islands/organization-admin-step-up';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** What sign-in answered one people change with. */
export type PeopleChangeOutcome =
	| { readonly kind: 'done' }
	/** Sign-in needs a recent second factor before this change; nothing was changed. */
	| { readonly kind: 'second-factor-required' }
	/** Refused for a reason a retry does not change, in sign-in's own code or message. */
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'unavailable' };

/** Better Auth's error body: an upper-case `code` and a `message`, either of which may be absent. */
const changeRefusalBodySchema = z
	.object({
		code: z.string().optional(),
		message: z.string().optional(),
		error: z.string().optional(),
	})
	.catch({});

/** Reads a people-change response as sign-in's organization routes answer it. */
export function peopleChangeOutcomeFromResponse(
	status: number,
	body: unknown,
): PeopleChangeOutcome {
	if (status >= 200 && status < 300) return { kind: 'done' };
	if (status >= 500 || status < 400) return { kind: 'unavailable' };
	const refusal = changeRefusalBodySchema.parse(body);
	if (refusal.code === 'SECOND_FACTOR_REQUIRED') return { kind: 'second-factor-required' };
	return { kind: 'refused', reason: refusal.code ?? refusal.message ?? refusal.error ?? 'refused' };
}

/** Owner-readable words for a refusal: sign-in's own codes first, then Better Auth's. */
export function peopleChangeRefusalWords(reason: string): string {
	switch (reason) {
		case 'owner-invitation-not-allowed':
			return 'Owners cannot be invited. Invite them as a member.';
		case 'owner-removal-not-allowed':
			return 'Owners cannot be removed.';
		case 'people-change-already-started':
			return 'Another change to people is still being saved. Try again.';
		case 'secondFactorRequired':
			return 'Sign-in still needs a recent confirmation for this change.';
		case 'USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION':
			return 'That person is already a member.';
		case 'USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION':
			return 'That person already has a pending invitation.';
		case 'MEMBER_NOT_FOUND':
			return 'That person is no longer a member.';
		default:
			return 'Sign-in refused that change.';
	}
}

export interface OrganizationPeopleInviteRequest {
	readonly organizationId: OrganizationId;
	readonly email: string;
	/** Sign-in refuses owner invitations; members are invited as members. */
	readonly role: 'member';
}
export interface OrganizationPeopleRemoveRequest {
	readonly organizationId: OrganizationId;
	readonly memberIdOrEmail: string;
}

/**
 * The owner's people changes and the confirmation sign-in asks for before them. Given only
 * together: a change without its confirmation would be refused whenever the last one is stale.
 */
export interface OrganizationPeopleManagement {
	readonly invite: (request: OrganizationPeopleInviteRequest) => Promise<PeopleChangeOutcome>;
	readonly removeMember: (request: OrganizationPeopleRemoveRequest) => Promise<PeopleChangeOutcome>;
	readonly verifySecondFactor: (factor: SecondFactorCode) => Promise<boolean>;
	readonly confirmPasskey?: () => Promise<boolean>;
}

/** A change's ending as the page reports it. */
export type PeopleChangeEnding = PeopleChangeOutcome | { readonly kind: 'not-confirmed' };

export function peopleChangeEndingWords(ending: PeopleChangeEnding, done: string): string {
	switch (ending.kind) {
		case 'done':
			return done;
		case 'refused':
			return peopleChangeRefusalWords(ending.reason);
		case 'second-factor-required':
			return peopleChangeRefusalWords('secondFactorRequired');
		case 'not-confirmed':
			return 'Not confirmed; nothing was changed.';
		case 'unavailable':
			return 'Sign-in is unavailable. Try again.';
		default:
			return ending satisfies never;
	}
}

/**
 * Runs people changes with sign-in's step-up: on `second-factor-required` it shows the
 * confirmation and, once confirmed, sends the same change once more. Sign-in refused the first
 * before changing anything, so the retry cannot change twice. Changes that overlap share the one
 * confirmation: its answer settles every change waiting on it.
 */
export function usePeopleChangeStepUp(management: OrganizationPeopleManagement | undefined): {
	readonly runChange: (change: () => Promise<PeopleChangeOutcome>) => Promise<PeopleChangeEnding>;
	readonly stepUp: React.ReactElement | null;
} {
	const [shown, setShown] = React.useState(false);
	const waiters = React.useRef<((confirmed: boolean) => void)[]>([]);
	React.useEffect(
		() => (): void => {
			for (const resolve of waiters.current.splice(0)) resolve(false);
		},
		[],
	);
	function finish(confirmed: boolean): void {
		const toSettle = waiters.current.splice(0);
		setShown(false);
		for (const resolve of toSettle) resolve(confirmed);
	}
	const runChange = React.useCallback(
		async (change: () => Promise<PeopleChangeOutcome>): Promise<PeopleChangeEnding> => {
			const attempt = (): Promise<PeopleChangeOutcome> =>
				change().catch((): PeopleChangeOutcome => ({ kind: 'unavailable' }));
			const first = await attempt();
			if (first.kind !== 'second-factor-required') return first;
			const confirmed = await new Promise<boolean>((resolve): void => {
				waiters.current.push(resolve);
				setShown(true);
			});
			if (!confirmed) return { kind: 'not-confirmed' };
			return attempt();
		},
		[],
	);
	return {
		runChange,
		stepUp:
			shown && management !== undefined ? (
				<StepUpConfirmation
					verify={management.verifySecondFactor}
					{...(management.confirmPasskey === undefined
						? {}
						: { confirmPasskey: management.confirmPasskey })}
					finish={finish}
				/>
			) : null,
	};
}

/** A member row's remove action: asked once, then sent. One removal runs at a time. */
export type MemberRemoval =
	| { readonly kind: 'idle' }
	| { readonly kind: 'confirming'; readonly email: string }
	| { readonly kind: 'removing'; readonly email: string };

/** Clicks inside a row's action stay there, so the row's own lookup does not run. */
function stopRowLookup(event: React.MouseEvent<HTMLElement>): void {
	event.stopPropagation();
}

/**
 * A member row's remove action, kept inside the Role cell: an icon until asked, then Remove or
 * Keep. Clicks stay in the cell, so the row's own lookup does not run.
 */
export function RemoveMemberControl(props: {
	readonly email: string;
	readonly removal: MemberRemoval;
	readonly ask: () => void;
	readonly keep: () => void;
	readonly remove: () => void;
}): React.ReactElement {
	const thisRow = props.removal.kind !== 'idle' && props.removal.email === props.email;
	if (thisRow && props.removal.kind === 'confirming')
		return (
			<span className="flex items-center gap-1" onClick={stopRowLookup}>
				<Button type="button" size="sm" variant="destructive" onClick={props.remove}>
					Remove
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={props.keep}>
					Keep
				</Button>
			</span>
		);
	const removing = thisRow && props.removal.kind === 'removing';
	return (
		<Button
			type="button"
			size="icon-sm"
			variant="ghost"
			aria-label={`Remove ${props.email}`}
			title="Remove from organization"
			disabled={props.removal.kind === 'removing'}
			onClick={(event: React.MouseEvent<HTMLButtonElement>): void => {
				event.stopPropagation();
				props.ask();
			}}
		>
			{removing ? <Spinner /> : <UserMinus aria-hidden="true" />}
		</Button>
	);
}

const inviteEmailSchema = organizationPersonLookupRequestSchema.shape.email;

/** Invites one person as a member; a sent invitation rereads the people list. */
export function InvitePerson(props: {
	readonly organizationId: OrganizationId;
	readonly management: OrganizationPeopleManagement;
	readonly runChange: (change: () => Promise<PeopleChangeOutcome>) => Promise<PeopleChangeEnding>;
	readonly invited: () => void;
}): React.ReactElement {
	const [email, setEmail] = React.useState('');
	const [sending, setSending] = React.useState(false);
	const [invalid, setInvalid] = React.useState(false);
	const [result, setResult] = React.useState<{
		readonly ending: PeopleChangeEnding;
		readonly words: string;
	} | null>(null);
	const mounted = React.useRef(true);
	React.useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);

	async function submit(): Promise<void> {
		if (sending) return;
		const parsed = inviteEmailSchema.safeParse(email);
		setResult(null);
		if (!parsed.success) {
			setInvalid(true);
			return;
		}
		setInvalid(false);
		setSending(true);
		const ending = await props.runChange(() =>
			props.management.invite({
				organizationId: props.organizationId,
				email: parsed.data,
				role: 'member',
			}),
		);
		if (!mounted.current) return;
		setSending(false);
		setResult({
			ending,
			words: peopleChangeEndingWords(ending, `Invitation sent to ${parsed.data}.`),
		});
		if (ending.kind === 'done') {
			setEmail('');
			props.invited();
		}
	}

	return (
		<section aria-labelledby="invite-heading" className="flex min-w-0 flex-col gap-3">
			<h2 id="invite-heading" className="text-sm font-medium">
				Invite a person
			</h2>
			<form
				id="invite-person"
				noValidate
				className="flex flex-col gap-3"
				onSubmit={(event: React.FormEvent<HTMLFormElement>): void => {
					event.preventDefault();
					void submit();
				}}
			>
				<Field>
					<FieldLabel htmlFor="invite-email">Person to invite</FieldLabel>
					<InputGroup>
						<InputGroupInput
							id="invite-email"
							type="email"
							value={email}
							autoComplete="off"
							disabled={sending}
							aria-invalid={invalid}
							aria-describedby="invite-email-help"
							onChange={(event: React.ChangeEvent<HTMLInputElement>): void => {
								setEmail(event.target.value);
								setInvalid(false);
							}}
						/>
					</InputGroup>
					<FieldDescription id="invite-email-help">
						{invalid
							? 'Enter a valid email.'
							: 'They join as a member once they sign in with this email.'}
					</FieldDescription>
				</Field>
				<Button type="submit" disabled={sending}>
					{sending ? 'Sending…' : 'Send invite'}
				</Button>
			</form>
			{result !== null &&
				(result.ending.kind === 'done' ? (
					<p id="invite-status" role="status" className="text-sm text-positive">
						{result.words}
					</p>
				) : (
					<p id="invite-status" role="alert" className="text-sm text-destructive">
						{result.words}
					</p>
				))}
		</section>
	);
}
