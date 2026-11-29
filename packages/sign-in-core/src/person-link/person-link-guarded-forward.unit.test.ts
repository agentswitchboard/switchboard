import { expect, it } from 'vitest';

import { personLinkTokenClaimsSchema } from '#sign-in-core/contracts/person-link-token';
import type { ForgottenOrganizationRecovery } from '#sign-in-core/organizations/organization-central-recovery';
import {
	runOrganizationFleetCall,
	type OrganizationFleetCallReadiness,
	type RunOrganizationFleetCall,
} from '#sign-in-core/organizations/organization-fleet-call';
import { forwardGuardedPersonLink } from '#sign-in-core/person-link/person-link-guarded-forward';
import type { PersonLinkRouteOutcome } from '#sign-in-core/person-link/person-link-route';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-000000000001');
const claims = personLinkTokenClaimsSchema.parse({
	iss: 'https://sign-in.example.invalid',
	aud: 'https://sign-in.example.invalid/audiences/central-person-link',
	sub: '019a3dce-2000-7000-8000-000000000003',
	iat: 2_208_988_800,
	exp: 2_208_988_860,
	jti: '019a3dce-2000-7000-8000-000000000004',
	token_profile: 'person-link',
	organization_id: organizationId,
	authorization_subject_id: '019a3dce-2000-7000-8000-000000000002',
	person_revision: 1,
	organization_revision: 1,
	permission_policy_digest: 'a'.repeat(64),
	permissions: [],
	session_expires_at_ms: 2_208_992_400_000,
	authorization_snapshot_at_ms: 2_208_988_800_000,
	authorization_snapshot_valid_until_ms: 2_208_988_860_000,
});
const authorized: PersonLinkRouteOutcome = { kind: 'authorized', organizationId, claims };

const ready: OrganizationFleetCallReadiness = {
	kind: 'ready',
	renewal: { kind: 'current' },
	revisions: { kind: 'delivered', acknowledged: 0, deferred: 0, discrepancies: 0 },
};
const heldBack: OrganizationFleetCallReadiness = {
	kind: 'unavailable',
	renewal: { kind: 'unanswered', reason: 'unavailable' },
	revisions: { kind: 'not-attempted' },
};

/**
 * The production guard run over scripted steps, and every step the upgrade took in order: the
 * guard's prepare and recover, each signature and each forward with whether it carried a signal.
 */
function scripted(props: {
	readonly readiness: readonly OrganizationFleetCallReadiness[];
	readonly recovery?: ForgottenOrganizationRecovery;
	readonly replies: readonly (Response | 'throws')[];
}): {
	readonly steps: string[];
	readonly run: (decision: PersonLinkRouteOutcome) => ReturnType<typeof forwardGuardedPersonLink>;
} {
	const steps: string[] = [];
	const readiness = [...props.readiness];
	const replies = [...props.replies];
	const runFleetCall: RunOrganizationFleetCall = async (call) =>
		runOrganizationFleetCall({
			deadline: new AbortController().signal,
			call,
			steps: {
				prepare: async () => {
					steps.push('prepare');
					return readiness.shift() ?? heldBack;
				},
				recover: async () => {
					steps.push('recover');
					return props.recovery ?? { kind: 'budget-spent' };
				},
			},
		});
	return {
		steps,
		run: async (decision) =>
			forwardGuardedPersonLink({
				decision,
				runFleetCall,
				signToken: async (signed) => {
					steps.push(`sign:${signed === claims ? 'decided-claims' : 'other-claims'}`);
					return { kind: 'signed', token: `token-${String(steps.length)}` };
				},
				forward: async ({ token, signal }) => {
					steps.push(`forward:${token}:${signal === null ? 'no-signal' : 'signal'}`);
					const reply = replies.shift();
					if (reply === undefined || reply === 'throws') throw new Error('Link closed');
					return reply;
				},
			}),
	};
}

it('a guard that keeps the call back answers 503 central-link-unavailable; nothing is signed or forwarded', async (): Promise<void> => {
	// Arrange
	const upgrade = scripted({ readiness: [heldBack], replies: [] });
	// Act
	const result = await upgrade.run(authorized);
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(upgrade.steps).toEqual(['prepare']);
});

it('a ready guard is followed by the signature and then the forward, whose answer is returned unchanged', async (): Promise<void> => {
	// Arrange
	const central = new Response(null, { status: 204 });
	const upgrade = scripted({ readiness: [ready], replies: [central] });
	// Act
	const result = await upgrade.run(authorized);
	// Assert
	expect(result).toEqual({ kind: 'forwarded', response: central });
	expect(upgrade.steps).toEqual(['prepare', 'sign:decided-claims', 'forward:token-2:no-signal']);
});

it('a refused caller gets its own refusal and the guard never runs', async (): Promise<void> => {
	// Arrange
	const upgrade = scripted({ readiness: [ready], replies: [new Response(null, { status: 204 })] });
	// Act
	const result = await upgrade.run({ kind: 'refuse', status: 401, reason: 'proof-refused' });
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 401, reason: 'proof-refused' });
	expect(upgrade.steps).toEqual([]);
});

it("after central's own 503 and a recovery, the retry signs again and carries the run's deadline to the link", async (): Promise<void> => {
	// Arrange: central has forgotten the organization; recovery sets it up again.
	const retried = new Response(null, { status: 204 });
	const upgrade = scripted({
		readiness: [ready, ready],
		recovery: { kind: 'recovered' },
		replies: [new Response(null, { status: 503 }), retried],
	});
	// Act
	const result = await upgrade.run(authorized);
	// Assert
	expect(result).toEqual({ kind: 'forwarded', response: retried });
	expect(upgrade.steps).toEqual([
		'prepare',
		'sign:decided-claims',
		'forward:token-2:no-signal',
		'recover',
		'prepare',
		'sign:decided-claims',
		'forward:token-6:signal',
	]);
});

it('a link that fails in transport answers 503 central-link-unavailable and is never probed', async (): Promise<void> => {
	// Arrange
	const upgrade = scripted({ readiness: [ready], replies: ['throws'] });
	// Act
	const result = await upgrade.run(authorized);
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(upgrade.steps).toEqual(['prepare', 'sign:decided-claims', 'forward:token-2:no-signal']);
});

it('a deadline that fires while the retry is being signed answers 503 and forwards nothing', async (): Promise<void> => {
	// Arrange: central has forgotten the organization; recovery sets it up again, and the run's
	// deadline fires while the retry's person-link token is being signed.
	const deadline = new AbortController();
	const steps: string[] = [];
	const readiness = [ready, ready];
	const replies = [new Response(null, { status: 503 })];
	const runFleetCall: RunOrganizationFleetCall = async (call) =>
		runOrganizationFleetCall({
			deadline: deadline.signal,
			call,
			steps: {
				prepare: async () => {
					steps.push('prepare');
					return readiness.shift() ?? heldBack;
				},
				recover: async () => {
					steps.push('recover');
					return { kind: 'recovered' };
				},
			},
		});
	let signatures = 0;

	// Act
	const result = await forwardGuardedPersonLink({
		decision: authorized,
		runFleetCall,
		signToken: async () => {
			signatures += 1;
			steps.push(`sign:${String(signatures)}`);
			if (signatures === 2) deadline.abort(new DOMException('Deadline', 'TimeoutError'));
			return { kind: 'signed', token: `token-${String(signatures)}` };
		},
		forward: async ({ token, signal }) => {
			steps.push(`forward:${token}:${signal === null ? 'no-signal' : 'signal'}`);
			const reply = replies.shift();
			if (reply === undefined) throw new Error('Link closed');
			return reply;
		},
	});
	// The retry's send outlives the run's answer; let it finish before reading its steps.
	await new Promise<void>((resolve): void => {
		setImmediate(resolve);
	});

	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(steps).toEqual([
		'prepare',
		'sign:1',
		'forward:token-1:no-signal',
		'recover',
		'prepare',
		'sign:2',
	]);
});
