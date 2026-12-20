import { z } from 'zod';

import {
	decodeSigningBytes,
	encodeSigningBytes,
	u32be,
	type SignInPqCrypto,
} from '#sign-in-core/signing-keys/pq-crypto-port';

export const kekSlotSchema = z.enum(['slotA', 'slotB']);
export type KekSlotId = z.infer<typeof kekSlotSchema>;
export const kekGenerationSchema = z.int().min(1).max(0xffff_ffff);
export const signInKekSlotSchema = z.strictObject({
	kek_id: z.uuidv7().lowercase(),
	generation: kekGenerationSchema,
	key_b64url: z
		.string()
		.length(43)
		.refine((value) => canonicalLength(value, 32)),
});
export type SignInKekSlotEntry = Readonly<z.infer<typeof signInKekSlotSchema>>;
export const kekIdentitySchema = z.strictObject({
	slot: kekSlotSchema,
	kekId: z.uuidv7().lowercase(),
	generation: kekGenerationSchema,
	fingerprintB64url: z
		.string()
		.length(86)
		.refine((value) => canonicalLength(value, 64)),
});
export type KekMaterialIdentity = Readonly<z.infer<typeof kekIdentitySchema>>;

export function canonicalLength(value: string, length: number): boolean {
	let bytes: Uint8Array | undefined;
	try {
		bytes = decodeSigningBytes(value);
		return bytes.length === length;
	} catch {
		return false;
	} finally {
		bytes?.fill(0);
	}
}
export function sameKek(left: KekMaterialIdentity, right: KekMaterialIdentity): boolean {
	return (
		left.slot === right.slot &&
		left.kekId === right.kekId &&
		left.generation === right.generation &&
		left.fingerprintB64url === right.fingerprintB64url
	);
}
export async function identifyKek(
	slot: KekSlotId,
	entry: SignInKekSlotEntry,
	crypto: SignInPqCrypto,
): Promise<KekMaterialIdentity> {
	return {
		slot,
		kekId: entry.kek_id,
		generation: entry.generation,
		fingerprintB64url: await kekFingerprint(entry, crypto),
	};
}
export async function kekFingerprint(
	entry: SignInKekSlotEntry,
	crypto: SignInPqCrypto,
): Promise<string> {
	const prefix = new TextEncoder().encode('switchboard/kek-id/v1\0sign-in\0' + entry.kek_id);
	const data = new Uint8Array(prefix.length + 36);
	const bytes = decodeSigningBytes(entry.key_b64url);
	try {
		if (bytes.length !== 32) throw new Error('Invalid KEK');
		data.set(prefix);
		data.set(u32be(entry.generation), prefix.length);
		data.set(bytes, prefix.length + 4);
		return encodeSigningBytes(await crypto.sha512(data));
	} finally {
		bytes.fill(0);
		data.fill(0);
	}
}
export type SlotBindingState =
	| { readonly kind: 'absent' }
	| { readonly kind: 'malformed'; readonly reason: string }
	| {
			readonly kind: 'present';
			readonly entry: SignInKekSlotEntry;
			readonly identity: KekMaterialIdentity;
	  };
export type SignInKekBindings = Readonly<Record<KekSlotId, SlotBindingState>>;
export interface SignInSlotInputs {
	readonly slotA?: unknown;
	readonly slotB?: unknown;
}
export async function parseSignInKekSlotBinding(
	slot: KekSlotId,
	raw: unknown,
	crypto: SignInPqCrypto,
): Promise<SlotBindingState> {
	if (raw === undefined) return { kind: 'absent' };
	try {
		const entry = Object.freeze(
			signInKekSlotSchema.parse(typeof raw === 'string' ? JSON.parse(raw) : raw),
		);
		return { kind: 'present', entry, identity: await identifyKek(slot, entry, crypto) };
	} catch {
		return { kind: 'malformed', reason: 'Invalid signing KEK slot' };
	}
}
export async function parseSignInDualSlotBindings(
	inputs: SignInSlotInputs,
	crypto: SignInPqCrypto,
): Promise<SignInKekBindings> {
	const [slotA, slotB] = await Promise.all([
		parseSignInKekSlotBinding('slotA', inputs.slotA, crypto),
		parseSignInKekSlotBinding('slotB', inputs.slotB, crypto),
	]);
	if (slotA.kind === 'present' && slotB.kind === 'present') {
		const reason =
			slotA.identity.kekId === slotB.identity.kekId
				? 'DuplicateKekId'
				: slotA.identity.generation === slotB.identity.generation
					? 'SlotCollision'
					: null;
		if (reason)
			return { slotA: { kind: 'malformed', reason }, slotB: { kind: 'malformed', reason } };
	}
	return { slotA, slotB };
}
const probeSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('absent') }),
	z.strictObject({ kind: z.literal('malformed'), reason: z.string() }),
	z.strictObject({ kind: z.literal('present'), identity: kekIdentitySchema }),
]);
export const runtimeSlotsSchema = z.strictObject({ slotA: probeSchema, slotB: probeSchema });
export type RuntimeSlots = z.infer<typeof runtimeSlotsSchema>;
function publicProbe(binding: SlotBindingState): z.infer<typeof probeSchema> {
	return binding.kind === 'present' ? { kind: 'present', identity: binding.identity } : binding;
}
export function runtimeSlots(bindings: SignInKekBindings): RuntimeSlots {
	return { slotA: publicProbe(bindings.slotA), slotB: publicProbe(bindings.slotB) };
}
