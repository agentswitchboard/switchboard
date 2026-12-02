import { readTailnetName, type RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import { readInitializedMachineName } from '#sign-in-host-node/pair/pair-files';
import {
	PairRefusal,
	resolvePairRoot,
	resolvePairSettings,
	type PairSettings,
} from '#sign-in-host-node/pair/pair-settings';

export type ServeInspection = 'inspect' | 'unavailable';

export async function resolveLocalPairSettings(props: {
	readonly input: Parameters<typeof resolvePairSettings>[0]['input'];
	readonly home: string;
	readonly nodeBinary: string;
	readonly mode: 'start-with-serve' | 'stop-or-status' | 'local';
	readonly run: RunPairCommand;
}): Promise<{ readonly settings: PairSettings; readonly serveInspection: ServeInspection }> {
	const { input, home, mode, run } = props;
	let machineName = input.machineName;
	let serveInspection: ServeInspection = 'inspect';
	if (machineName === undefined || mode === 'start-with-serve') {
		try {
			machineName = await readTailnetName(run);
		} catch (error) {
			if (mode !== 'stop-or-status') throw error;
			machineName = await readInitializedMachineName(resolvePairRoot(input, home), home);
			serveInspection = 'unavailable';
		}
	}
	if (
		mode === 'start-with-serve' &&
		input.machineName !== undefined &&
		input.machineName !== machineName
	)
		throw new PairRefusal('machineName must match this Mac’s Tailscale DNS name for Serve.');
	return {
		settings: resolvePairSettings({ input, home, nodeBinary: props.nodeBinary, machineName }),
		serveInspection,
	};
}
