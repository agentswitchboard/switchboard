import { dispatchSigningRecovery } from '@agent-collaboration/sign-in-core/better-auth';
import { WorkerEntrypoint } from 'cloudflare:workers';

import { readRecoveryBootstrapConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

export class SignInSigningKeyRecovery extends WorkerEntrypoint<AuthWorkerEnv> {
	async #dispatch(action: string, auth: unknown, payload: unknown): Promise<unknown> {
		return dispatchSigningRecovery(readRecoveryBootstrapConfiguration(this.env), {
			action,
			auth,
			payload,
		});
	}
	status(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('status', auth, payload);
	}
	runtimeSlotIdentity(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('runtimeSlotIdentity', auth, payload);
	}
	initializeEmptyStore(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('initializeEmptyStore', auth, payload);
	}
	stage(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('stage', auth, payload);
	}
	activate(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('activate', auth, payload);
	}
	retire(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('retire', auth, payload);
	}
	revoke(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('revoke', auth, payload);
	}
	rewrap(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('rewrap', auth, payload);
	}
	fenceOldDatabase(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('fenceOldDatabase', auth, payload);
	}
	beginRecovery(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('beginRecovery', auth, payload);
	}
	replaceRecoveryStage(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('replaceRecoveryStage', auth, payload);
	}
	stageRecoveryReplacement(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('stageRecoveryReplacement', auth, payload);
	}
	completeRecovery(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('completeRecovery', auth, payload);
	}
	reSignOrganizationsForKeyChange(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('reSignOrganizationsForKeyChange', auth, payload);
	}
	transition(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('transition', auth, payload);
	}
	initializeDualSlot(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('initializeDualSlot', auth, payload);
	}
	bootstrapReplacement(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('bootstrapReplacement', auth, payload);
	}
	beginPrepare(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('beginPrepare', auth, payload);
	}
	abortPrepare(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('abortPrepare', auth, payload);
	}
	promoteWriter(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('promoteWriter', auth, payload);
	}
	installWriteBarrier(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('installWriteBarrier', auth, payload);
	}
	startSweep(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('startSweep', auth, payload);
	}
	advanceSweepPage(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('advanceSweepPage', auth, payload);
	}
	completeSweep(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('completeSweep', auth, payload);
	}
	finalizeRetirement(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('finalizeRetirement', auth, payload);
	}
	enterRecoveryFence(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('enterRecoveryFence', auth, payload);
	}
	bindRecoverySlot(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('bindRecoverySlot', auth, payload);
	}
	markRecoveryProgress(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('markRecoveryProgress', auth, payload);
	}
	abandonFailedRecoverySlot(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('abandonFailedRecoverySlot', auth, payload);
	}
	completeDualSlotRecovery(auth: unknown, payload: unknown = {}): Promise<unknown> {
		return this.#dispatch('completeDualSlotRecovery', auth, payload);
	}
}
