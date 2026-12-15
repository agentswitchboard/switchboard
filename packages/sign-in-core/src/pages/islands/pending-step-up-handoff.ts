import { z } from 'zod';

import { personLinkCalls } from '#sign-in-core/person-link/person-link-calls';

export const pendingStepUpSchema = z.strictObject({
	call: z.string().refine((call) => Object.hasOwn(personLinkCalls, call)),
	operationId: z.uuidv7(),
	payloadDigest: z.string().regex(/^[a-f0-9]{64}$/u),
	actionLabel: z.string(),
	returnTo: z
		.string()
		.refine((path) => path.startsWith('/') && !path.startsWith('//') && !/[\\#\p{Cc}]/u.test(path)),
	expiresAt: z.number().int().nonnegative(),
});
export type PendingStepUp = z.infer<typeof pendingStepUpSchema>;
export interface StepUpHandoffPorts {
	readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
	readonly digest: (payload: string) => Promise<string>;
	readonly now: () => number;
	readonly returnTo: () => string;
	readonly navigate: (href: string) => void;
}
export function pendingStepUpKey(organizationId: string): string {
	return `switchboard:pending-step-up:v1:${organizationId}`;
}
export async function digestStepUpPayload(
	payload: string,
	subtle: Pick<SubtleCrypto, 'digest'>,
): Promise<string> {
	return Array.from(
		new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(payload))),
		(byte) => byte.toString(16).padStart(2, '0'),
	).join('');
}
export function consumePendingStepUp(
	organizationId: string,
	ports: StepUpHandoffPorts,
): PendingStepUp | null {
	try {
		const raw = ports.storage?.getItem(pendingStepUpKey(organizationId));
		ports.storage?.removeItem(pendingStepUpKey(organizationId));
		if (raw === undefined || raw === null) return null;
		const parsed = pendingStepUpSchema.safeParse(JSON.parse(raw));
		return parsed.success &&
			ports.now() < parsed.data.expiresAt &&
			parsed.data.expiresAt <= ports.now() + 300_000
			? parsed.data
			: null;
	} catch {
		return null;
	}
}
