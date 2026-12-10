// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { approvalsSessionFactors } from '#sign-in-core/pages/islands/approvals-island';
import {
	card,
	cardButton,
	click,
	organizationId,
	standInCentral,
	type ScriptedReply,
	type SentCall,
	type StandInCentral,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import { SignedInApprovals } from '#sign-in-core/pages/islands/signed-in-approvals';
import {
	admissionApproval,
	approvedAdmission,
} from '#sign-in-core/person-link/session-approvals-test-fixtures';

const research = { organizationId, organizationName: 'Research', role: 'owner' as const };

/** `/approvals` as the server bootstraps it, with or without the enrolled-passkey fact. */
function approvalsNavigation(hasEnrolledPasskey: boolean | undefined): SignedInNavigationState {
	return {
		page: '/approvals',
		destinations: ['/approvals'],
		activeOrganization: research,
		choices: [research],
		showOrganizationAdmin: false,
		...(hasEnrolledPasskey === undefined ? {} : { hasEnrolledPasskey }),
	};
}

/** Lists one admission; its first decision asks for a second factor, the retry decides it. */
function stepUpThenDecided(sent: SentCall & { readonly link: number }): ScriptedReply {
	if (sent.body['operation'] === 'listMyMachineSessionApprovals')
		return { kind: 'answer', body: { result: 'page', approvals: [admissionApproval], next: null } };
	return {
		kind: 'answer',
		body:
			sent.link === 1
				? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
				: { result: 'decided', approval: approvedAdmission },
	};
}

function decisionLinks(central: StandInCentral): readonly number[] {
	return central.sessionCalls
		.filter(({ body }) => body['operation'] === 'decideSessionApproval')
		.map(({ link }) => link);
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await React.act(async () => {
		root?.unmount();
	});
	root = null;
	host?.remove();
	host = null;
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** The real `/approvals` island composition, with the factors the island would choose. */
async function renderApprovalsIsland(props: {
	readonly central: StandInCentral;
	readonly hasEnrolledPasskey: boolean | undefined;
	readonly webAuthnAvailable: boolean;
}): Promise<void> {
	const navigation = approvalsNavigation(props.hasEnrolledPasskey);
	await React.act(async () => {
		root?.render(
			React.createElement(SignedInApprovals, {
				navigation,
				personLink: props.central.ports,
				sessionApprovalFactors: approvalsSessionFactors(navigation, props.webAuthnAvailable),
			}),
		);
	});
	await vi.waitFor(() => {
		expect(card(admissionApproval.approvalId)).not.toBeNull();
	});
}

it.each([
	{ hasEnrolledPasskey: false, webAuthnAvailable: true, offersPasskey: false },
	{ hasEnrolledPasskey: undefined, webAuthnAvailable: true, offersPasskey: false },
	{ hasEnrolledPasskey: true, webAuthnAvailable: false, offersPasskey: false },
	{ hasEnrolledPasskey: true, webAuthnAvailable: true, offersPasskey: true },
] as const)(
	'offers the passkey ($offersPasskey) only with an enrolled passkey ($hasEnrolledPasskey) and WebAuthn ($webAuthnAvailable)',
	({ hasEnrolledPasskey, webAuthnAvailable, offersPasskey }) => {
		// Act
		const factors = approvalsSessionFactors(
			approvalsNavigation(hasEnrolledPasskey),
			webAuthnAvailable,
		);

		// Assert
		expect(factors.confirmPasskey).toBe(offersPasskey ? confirmBrowserPasskey : undefined);
		expect(typeof factors.verifySecondFactor).toBe('function');
	},
);

it('for a person with no enrolled passkey, one press opens the step-up dialog on the app code with no passkey error or switch', async () => {
	// Arrange
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	await renderApprovalsIsland({ central, hasEnrolledPasskey: false, webAuthnAvailable: true });
	const { approvalId } = admissionApproval;
	// No arming button: the decision is one press.
	expect(card(approvalId)?.querySelector('[data-sb-confirm-phase]')).toBeNull();

	// Act
	await click(cardButton(approvalId, 'Approve admission'));

	// Assert
	expect(decisionLinks(central)).toEqual([1]);
	expect(cardButton(approvalId, 'Confirm with passkey')).toBeUndefined();
	expect(document.querySelector('[data-sb-step-up-dialog]')).not.toBeNull();
	expect(document.getElementById('step-up')?.getAttribute('data-sb-step-up-method')).toBe('app');
	expect(document.getElementById('step-up-error')).toBeNull();
	expect(document.getElementById('step-up-passkey')).toBeNull();
	expect(document.querySelector('[data-sb-step-up-switch="passkey"]')).toBeNull();
});

it('for a person with an enrolled passkey and WebAuthn, the press arms the button into Confirm with passkey and sends nothing yet', async () => {
	// Arrange
	const central = standInCentral({ views: [], sessionApproval: stepUpThenDecided });
	await renderApprovalsIsland({ central, hasEnrolledPasskey: true, webAuthnAvailable: true });
	const { approvalId } = admissionApproval;
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

	// Act
	await click(cardButton(approvalId, 'Approve admission'));

	// Assert: arming first, then the armed passkey label; no decision is sent and no dialog opens.
	expect(cardButton(approvalId, 'Approve admission')?.getAttribute('data-sb-confirm-phase')).toBe(
		'arming',
	);
	await React.act(async () => {
		vi.advanceTimersByTime(500);
	});
	expect(
		cardButton(approvalId, 'Confirm with passkey')?.getAttribute('data-sb-confirm-phase'),
	).toBe('armed');
	expect(decisionLinks(central)).toEqual([]);
	expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
});
