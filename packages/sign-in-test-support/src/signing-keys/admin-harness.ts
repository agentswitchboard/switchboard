import {
	createSignInSigningKeyAdmin,
	type SignInSigningKeyAdmin,
} from '@agent-collaboration/sign-in-core/better-auth';

import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { invokeRecovery } from '#sign-in-test-support/test-fixtures/signing-key-fixture';

export type SigningHarness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type TestAdmin = {
	[M in keyof SignInSigningKeyAdmin]: (
		...args: Parameters<SignInSigningKeyAdmin[M]>
	) => Promise<unknown>;
};
export function signingAdmin(harness: SigningHarness): TestAdmin {
	const node =
		harness.providerConfiguration && createSignInSigningKeyAdmin(harness.providerConfiguration);
	return {
		initializeEmptyStore: (
			...args: Parameters<SignInSigningKeyAdmin['initializeEmptyStore']>
		): Promise<unknown> =>
			node
				? node.initializeEmptyStore(...args)
				: invokeRecovery(harness.miniflare, 'initializeEmptyStore', ...args),
		status: (...args: Parameters<SignInSigningKeyAdmin['status']>): Promise<unknown> =>
			node ? node.status(...args) : invokeRecovery(harness.miniflare, 'status', ...args),
		activate: (...args: Parameters<SignInSigningKeyAdmin['activate']>): Promise<unknown> =>
			node ? node.activate(...args) : invokeRecovery(harness.miniflare, 'activate', ...args),
		stage: (...args: Parameters<SignInSigningKeyAdmin['stage']>): Promise<unknown> =>
			node ? node.stage(...args) : invokeRecovery(harness.miniflare, 'stage', ...args),
		retire: (...args: Parameters<SignInSigningKeyAdmin['retire']>): Promise<unknown> =>
			node ? node.retire(...args) : invokeRecovery(harness.miniflare, 'retire', ...args),
		revoke: (...args: Parameters<SignInSigningKeyAdmin['revoke']>): Promise<unknown> =>
			node ? node.revoke(...args) : invokeRecovery(harness.miniflare, 'revoke', ...args),
		rewrap: (...args: Parameters<SignInSigningKeyAdmin['rewrap']>): Promise<unknown> =>
			node ? node.rewrap(...args) : invokeRecovery(harness.miniflare, 'rewrap', ...args),
		fenceOldDatabase: (
			...args: Parameters<SignInSigningKeyAdmin['fenceOldDatabase']>
		): Promise<unknown> =>
			node
				? node.fenceOldDatabase(...args)
				: invokeRecovery(harness.miniflare, 'fenceOldDatabase', ...args),
		beginRecovery: (
			...args: Parameters<SignInSigningKeyAdmin['beginRecovery']>
		): Promise<unknown> =>
			node
				? node.beginRecovery(...args)
				: invokeRecovery(harness.miniflare, 'beginRecovery', ...args),
		completeRecovery: (
			...args: Parameters<SignInSigningKeyAdmin['completeRecovery']>
		): Promise<unknown> =>
			node
				? node.completeRecovery(...args)
				: invokeRecovery(harness.miniflare, 'completeRecovery', ...args),
		reSignOrganizationsForKeyChange: (
			...args: Parameters<SignInSigningKeyAdmin['reSignOrganizationsForKeyChange']>
		): Promise<unknown> =>
			node
				? node.reSignOrganizationsForKeyChange(...args)
				: invokeRecovery(harness.miniflare, 'reSignOrganizationsForKeyChange', ...args),
	};
}
