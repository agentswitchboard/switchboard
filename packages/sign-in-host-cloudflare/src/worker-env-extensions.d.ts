declare global {
	// The idle slot is absent after retirement. Wrangler declares only required secrets.
	interface AuthWorkerEnv {
		readonly SIGN_IN_KEY_WRAP_KEK_SLOT_A?: string;
		readonly SIGN_IN_KEY_WRAP_KEK_SLOT_B?: string;
	}
}
export type WorkerSlotBindings = Pick<
	AuthWorkerEnv,
	'SIGN_IN_KEY_WRAP_KEK_SLOT_A' | 'SIGN_IN_KEY_WRAP_KEK_SLOT_B'
>;
