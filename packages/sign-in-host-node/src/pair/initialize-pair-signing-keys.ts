import { loadSignInSettings } from '#sign-in-host-node/cli/load-sign-in-settings';
import { PairRefusal } from '#sign-in-host-node/pair/pair-settings';
import { openNodeSignInDatabase } from '#sign-in-host-node/sign-in-database';
import {
	nodeSignInSettingsSchema,
	initializeNodeSignInSigningKeys,
} from '#sign-in-host-node/sign-in-node-host';

export async function initializePairSigningKeys(file: string, opId: string): Promise<void> {
	const loaded = await loadSignInSettings(file);
	if (loaded.kind !== 'loaded') throw new PairRefusal('Sign-in settings unavailable.');
	const parsed = nodeSignInSettingsSchema.safeParse(loaded.settings);
	if (!parsed.success) throw new PairRefusal('Invalid Sign-in settings.');
	const settings = parsed.data;
	const opened = await openNodeSignInDatabase({ stateDirectory: settings.stateDirectory });
	if (opened.kind !== 'available') throw new PairRefusal('Signing database unavailable.');
	try {
		const outcome = await initializeNodeSignInSigningKeys({
			settings,
			database: opened.database,
			opId,
		});
		if (outcome.kind !== 'committed' && outcome.kind !== 'acknowledged-prior')
			throw new PairRefusal('Signing initialization refused.');
	} finally {
		opened.database.close();
	}
}
