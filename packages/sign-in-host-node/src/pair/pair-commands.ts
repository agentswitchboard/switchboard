import { execFile } from 'node:child_process';

import {
	PairRefusal,
	parsePairJson,
	tailnetStatusSchema,
} from '#sign-in-host-node/pair/pair-settings';

export type PairCommandResult =
	| {
			readonly kind: 'returned';
			readonly code: number;
			readonly stdout: string;
			readonly stderr: string;
	  }
	| { readonly kind: 'unconfirmed' };

export type RunPairCommand = (
	program: string,
	args: readonly string[],
) => Promise<PairCommandResult>;

export const runPairCommand: RunPairCommand = (program, args) =>
	new Promise((resolve) => {
		execFile(
			program,
			args,
			{ timeout: 15_000, maxBuffer: 1024 * 1024 },
			(error, stdout, stderr): void => {
				if (error === null) resolve({ kind: 'returned', code: 0, stdout, stderr });
				else if (typeof error.code === 'number')
					resolve({ kind: 'returned', code: error.code, stdout, stderr });
				else resolve({ kind: 'unconfirmed' });
			},
		);
	});

export async function readTailnetName(run: RunPairCommand): Promise<string> {
	const result = await run('tailscale', ['status', '--json']);
	if (result.kind !== 'returned' || result.code !== 0)
		throw new PairRefusal('Could not read Tailscale status. Check that Tailscale is connected.');
	const status = tailnetStatusSchema.safeParse(parsePairJson(result.stdout));
	if (!status.success)
		throw new PairRefusal(
			'Tailscale must report a machine DNS name and an enabled HTTPS certificate domain.',
		);
	return status.data.Self.DNSName;
}
