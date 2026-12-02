/** @jsxImportSource react */
import * as React from 'react';
import { z } from 'zod';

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
 * confirmation and, once confirmed, sends the same change once more.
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
