import { z } from 'zod';

import { browserCodecs } from '#sign-in-core/person-link/browser-person-link-codecs';

export const pendingStepUpSchema = z
	.strictObject({
		personId: z.string().min(1).optional(),
		freshStepUpRequested: z.boolean().optional(),
		call: z.string().refine((call) => Object.hasOwn(browserCodecs, call)),
		operationId: z.uuidv7(),
		payloadDigest: z.string().regex(/^[a-f0-9]{64}$/u),
		actionLabel: z.string(),
		returnTo: z
			.string()
			.refine(
				(path) => path.startsWith('/') && !path.startsWith('//') && !/[\\#\p{Cc}]/u.test(path),
			),
		expiresAt: z.number().int().nonnegative(),
	})
	.refine((record) => record.freshStepUpRequested !== true || record.personId !== undefined);
export type PendingStepUp = z.infer<typeof pendingStepUpSchema>;
export interface StepUpHandoffPorts {
	readonly personId?: string | undefined;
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
			(parsed.data.freshStepUpRequested !== true ||
				(!!ports.personId && parsed.data.personId === ports.personId)) &&
			(parsed.data.call !== 'organizationTicketSigningKeys' ||
				parsed.data.freshStepUpRequested === true) &&
			ports.now() < parsed.data.expiresAt &&
			parsed.data.expiresAt <= ports.now() + 300_000
			? parsed.data
			: null;
	} catch {
		return null;
	}
}
