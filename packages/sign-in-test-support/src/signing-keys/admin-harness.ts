import {
	dispatchSigningRecovery,
	createOrganizationKeyChangeResign,
	type SignInSigningKeyAdmin,
} from '@agent-collaboration/sign-in-core/better-auth';

import {
	signRecoveryCall,
	operatorPins,
} from '#sign-in-test-support/signing-keys/recovery-operator';
import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import {
	invokeRecovery,
	signingSettings,
} from '#sign-in-test-support/test-fixtures/signing-key-fixture';
export type SigningHarness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type TestAdmin = {
	[Method in keyof SignInSigningKeyAdmin]: (
		...args: Parameters<SignInSigningKeyAdmin[Method]>
	) => Promise<unknown>;
};
export function signingAdmin(
	harness: SigningHarness,
	targetId = signingSettings.dbIdentity,
): TestAdmin {
	const config = harness.providerConfiguration;
	function call(action: string, payload: unknown = {}): Promise<unknown> {
		const now = harness.currentHostClockMs();
		const auth = signRecoveryCall({ action, payload, targetId, now });
		return config
			? dispatchSigningRecovery(
					{
						...config,
						recoveryOperatorPublicKeys: operatorPins,
						reSign: createOrganizationKeyChangeResign(config),
					},
					{ action, payload, auth },
				)
			: invokeRecovery(harness.miniflare, action, payload, targetId, now, auth);
	}
	return {
		status: (...args) => call('status', ...args),
		runtimeSlotIdentity: (...args) => call('runtimeSlotIdentity', ...args),
		initializeEmptyStore: (...args) => call('initializeEmptyStore', ...args),
		stage: (...args) => call('stage', ...args),
		activate: (...args) => call('activate', ...args),
		retire: (...args) => call('retire', ...args),
		revoke: (...args) => call('revoke', ...args),
		rewrap: (...args) => call('rewrap', ...args),
		fenceOldDatabase: (...args) => call('fenceOldDatabase', ...args),
		beginRecovery: (...args) => call('beginRecovery', ...args),
		replaceRecoveryStage: (...args) => call('replaceRecoveryStage', ...args),
		stageRecoveryReplacement: (...args) => call('stageRecoveryReplacement', ...args),
		completeRecovery: (...args) => call('completeRecovery', ...args),
		reSignOrganizationsForKeyChange: (...args) => call('reSignOrganizationsForKeyChange', ...args),
		transition: (...args) => call('transition', ...args),
	};
}
