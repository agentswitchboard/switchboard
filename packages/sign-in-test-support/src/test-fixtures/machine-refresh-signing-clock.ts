import { z } from 'zod';

export const machineRefreshSigningAdvanceHeader = 'x-auth-proof-machine-refresh-signing-advance-ms';

/** Called only at the test host's token route, before running its unchanged handler. */
export function readMachineRefreshSigningProbe(
	request: Request,
	grant: URLSearchParams,
): { readonly clientId: string; readonly milliseconds: number } | null {
	const milliseconds = request.headers.get(machineRefreshSigningAdvanceHeader);
	if (grant.get('grant_type') !== 'refresh_token' || milliseconds === null) return null;
	return {
		clientId: z.uuidv7().parse(grant.get('client_id')),
		milliseconds: z.coerce.number().int().positive().parse(milliseconds),
	};
}
