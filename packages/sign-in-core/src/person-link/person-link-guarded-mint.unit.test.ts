import { expect, it } from 'vitest';

import type { PersonLinkTokenRequest } from '#sign-in-core/contracts/person-link-mint';
import { personLinkTokenClaimsSchema } from '#sign-in-core/contracts/person-link-token';
import type { ForgottenOrganizationRecovery } from '#sign-in-core/organizations/organization-central-recovery';
import {
	runOrganizationFleetCall,
	type OrganizationFleetCallReadiness,
	type RunOrganizationFleetCall,
} from '#sign-in-core/organizations/organization-fleet-call';
import { mintGuardedPersonLink } from '#sign-in-core/person-link/person-link-guarded-mint';
import type { PersonLinkMintDecision } from '#sign-in-core/person-link/person-link-mint-route';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-000000000001');
const claims = personLinkTokenClaimsSchema.parse({
	iss: 'https://sign-in.example.invalid',
	aud: 'central-ws-web',
	sub: '019a3dce-2000-7000-8000-000000000003',
	sid: '019a3dce-2000-7000-8000-000000000005',
	iat: 2_208_988_800,
	exp: 2_208_988_860,
	jti: '019a3dce-2000-7000-8000-000000000004',
	token_profile: 'person-ws-web',
	organization_id: organizationId,
	authorization_subject_id: '019a3dce-2000-7000-8000-000000000002',
	person_revision: 1,
	organization_revision: 1,
	permission_policy_digest: 'a'.repeat(128),
	permissions: [],
	session_expires_at_ms: 2_208_992_400_000,
	authorization_snapshot_at_ms: 2_208_988_800_000,
	authorization_snapshot_valid_until_ms: 2_208_988_860_000,
});
function authorized(request: PersonLinkTokenRequest = {}): PersonLinkMintDecision {
	return { kind: 'authorized', organizationId, claims, request };
}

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
const pushMetUnavailable: OrganizationFleetCallReadiness = {
	kind: 'unavailable',
	renewal: { kind: 'current' },
	revisions: {
		kind: 'central-answered-unavailable',
		acknowledged: 0,
		deferred: 1,
		discrepancies: 0,
	},
};

/** The production guard run over scripted steps, and every step the mint took in order. */
function scripted(props: {
	readonly readiness: readonly OrganizationFleetCallReadiness[];
	readonly recovery?: ForgottenOrganizationRecovery;
	readonly deadline?: AbortController;
	readonly abortWhileSigning?: number;
}): {
	readonly steps: string[];
	readonly run: (decision: PersonLinkMintDecision) => ReturnType<typeof mintGuardedPersonLink>;
} {
	const steps: string[] = [];
	const readiness = [...props.readiness];
	const deadline = props.deadline ?? new AbortController();
	let signatures = 0;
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
					return props.recovery ?? { kind: 'budget-spent' };
				},
			},
		});
	return {
		steps,
		run: async (decision) =>
			mintGuardedPersonLink({
				decision,
				runFleetCall,
				signToken: async (signed) => {
					signatures += 1;
					steps.push(`sign:${signed === claims ? 'decided-claims' : 'other-claims'}`);
					if (signatures === props.abortWhileSigning)
						deadline.abort(new DOMException('Deadline', 'TimeoutError'));
					return { kind: 'signed', token: `token-${String(signatures)}` };
				},
			}),
	};
}

it('a guard that keeps the call back answers 503 central-link-unavailable and signs nothing', async (): Promise<void> => {
	// Arrange
	const mint = scripted({ readiness: [heldBack] });
	// Act
	const result = await mint.run(authorized());
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(mint.steps).toEqual(['prepare']);
});

it('a ready guard is followed by exactly one signature, whose token is the answer', async (): Promise<void> => {
	// Arrange
	const mint = scripted({ readiness: [ready] });
	// Act
	const result = await mint.run(authorized());
	// Assert
	expect(result).toEqual({
		kind: 'minted',
		organizationId,
		token: 'token-1',
		recovery: { kind: 'not-needed' },
	});
	expect(mint.steps).toEqual(['prepare', 'sign:decided-claims']);
});

it('a refused caller gets its own refusal and the guard never runs', async (): Promise<void> => {
	// Arrange
	const mint = scripted({ readiness: [ready] });
	// Act
	const result = await mint.run({ kind: 'refuse', status: 401, reason: 'proof-refused' });
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 401, reason: 'proof-refused' });
	expect(mint.steps).toEqual([]);
});

it('after a link that did not open, central holding nothing is recovered and one token is signed inside the run', async (): Promise<void> => {
	// Arrange: the client's dial met central's 503; central has forgotten the organization.
	const mint = scripted({ readiness: [ready, ready], recovery: { kind: 'recovered' } });
	// Act
	const result = await mint.run(authorized({ previousAttempt: 'not-opened' }));
	// Assert: the unopened dial is the call's first send; the one retry is the only signature.
	expect(result).toMatchObject({ kind: 'minted', token: 'token-1' });
	expect(mint.steps).toEqual(['prepare', 'recover', 'prepare', 'sign:decided-claims']);
});

it.each<{ readonly name: string; readonly recovery: ForgottenOrganizationRecovery }>([
	{
		name: 'central still holds the organization',
		recovery: { kind: 'not-forgotten', probe: 'current' },
	},
	{ name: 'no budget was left', recovery: { kind: 'budget-spent' } },
	{ name: 'another run is setting it up', recovery: { kind: 'contended' } },
])(
	'after a link that did not open, $name: 503 central-link-unavailable and nothing is signed',
	async ({ recovery }): Promise<void> => {
		// Arrange
		const mint = scripted({ readiness: [ready, ready], recovery });
		// Act
		const result = await mint.run(authorized({ previousAttempt: 'not-opened' }));
		// Assert
		expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
		expect(mint.steps).toEqual(['prepare', 'recover']);
	},
);

it('R-retrysignal: a deadline that fires while the recovery mint is signed answers 503 and drops the token', async (): Promise<void> => {
	// Arrange: recovery sets the organization up again; the run's deadline fires during the signature.
	const mint = scripted({
		readiness: [ready, ready],
		recovery: { kind: 'recovered' },
		abortWhileSigning: 1,
	});
	// Act
	const result = await mint.run(authorized({ previousAttempt: 'not-opened' }));
	// The retry's send outlives the run's answer; let it finish before reading its steps.
	await new Promise<void>((resolve): void => {
		setImmediate(resolve);
	});
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(mint.steps).toEqual(['prepare', 'recover', 'prepare', 'sign:decided-claims']);
});

it('a run whose deadline already passed after recovery signs nothing', async (): Promise<void> => {
	// Arrange
	const deadline = new AbortController();
	const mint = scripted({ readiness: [ready, ready], recovery: { kind: 'recovered' }, deadline });
	deadline.abort(new DOMException('Deadline', 'TimeoutError'));
	// Act
	const result = await mint.run(authorized({ previousAttempt: 'not-opened' }));
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(mint.steps).not.toContain('sign:decided-claims');
});

it('a push that met central 503 and recovered first lets a recovery mint sign once', async (): Promise<void> => {
	// Arrange: the guard's revision push met central's 503 and recovery set the organization up.
	const mint = scripted({
		readiness: [pushMetUnavailable, ready],
		recovery: { kind: 'recovered' },
	});
	// Act
	const result = await mint.run(authorized({ previousAttempt: 'not-opened' }));
	// Assert
	expect(result).toMatchObject({ kind: 'minted', token: 'token-1' });
	expect(mint.steps).toEqual(['prepare', 'recover', 'prepare', 'sign:decided-claims']);
});

it('an unavailable signer answers 503 signing-unavailable', async (): Promise<void> => {
	// Arrange
	const runFleetCall: RunOrganizationFleetCall = async (call) =>
		runOrganizationFleetCall({
			deadline: new AbortController().signal,
			call,
			steps: { prepare: async () => ready, recover: async () => ({ kind: 'budget-spent' }) },
		});
	// Act
	const result = await mintGuardedPersonLink({
		decision: authorized(),
		runFleetCall,
		signToken: async () => ({ kind: 'unavailable' }),
	});
	// Assert
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'signing-unavailable' });
});

it('R-retrysignal: a push-first recovery mint whose signer is held past the deadline answers 503 and releases no token', async (): Promise<void> => {
	// Arrange: the guard's push met central's 503 and recovery set the organization up; the
	// signer is still working when the run's deadline fires, and only finishes after it.
	const deadline = new AbortController();
	const { promise: signerReleased, resolve: releaseSigner } = Promise.withResolvers<void>();
	const signatures: string[] = [];
	const runFleetCall: RunOrganizationFleetCall = async (call) =>
		runOrganizationFleetCall({
			deadline: deadline.signal,
			call,
			steps: {
				prepare: (() => {
					const readiness = [pushMetUnavailable, ready];
					return async (): Promise<OrganizationFleetCallReadiness> => readiness.shift() ?? heldBack;
				})(),
				recover: async () => ({ kind: 'recovered' }),
			},
		});

	// Act
	const minting = mintGuardedPersonLink({
		decision: authorized({ previousAttempt: 'not-opened' }),
		runFleetCall,
		signToken: async () => {
			signatures.push('started');
			deadline.abort(new DOMException('Deadline', 'TimeoutError'));
			await signerReleased;
			signatures.push('finished');
			return { kind: 'signed', token: 'token-after-deadline' };
		},
	});
	const result = await Promise.race([
		minting,
		new Promise<'still-signing'>((resolve): void => {
			setImmediate((): void => resolve('still-signing'));
		}),
	]);
	releaseSigner();
	const settled = await minting;

	// Assert: the run answered at its deadline without waiting for the signer, and the token the
	// signer produced afterwards was never released.
	expect(result).toEqual({ kind: 'refuse', status: 503, reason: 'central-link-unavailable' });
	expect(settled).toEqual(result);
	expect(signatures).toEqual(['started', 'finished']);
});

it('D7: a normal first mint is not bounded by the run, so a deadline during its signature still mints', async (): Promise<void> => {
	// Arrange
	const mint = scripted({ readiness: [ready], abortWhileSigning: 1 });
	// Act
	const result = await mint.run(authorized());
	// Assert
	expect(result).toMatchObject({ kind: 'minted', token: 'token-1' });
	expect(mint.steps).toEqual(['prepare', 'sign:decided-claims']);
});
