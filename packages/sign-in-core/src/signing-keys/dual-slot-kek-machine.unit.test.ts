import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import {
	kekStateSchema,
	kekTransitionSchema,
	reservationSchema,
	authorizeKekReservation,
	transitionDualSlotKek,
	dualSlotKekTransitions,
	dualSlotRefusalTags,
} from '#sign-in-core/signing-keys/dual-slot-kek-machine';
import {
	parseSignInDualSlotBindings,
	identifyKek,
} from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import {
	sealSignInSigningSeed,
	unwrapAndDeriveSignInKey,
} from '#sign-in-core/signing-keys/envelope-v1';
import { bindSignInWebCrypto } from '#sign-in-core/signing-keys/webcrypto-signing';

import { dualSlotKekTransitionProvenance as provenance } from '../../contract-fixtures/dual-slot-kek-transitions/provenance';

const vector = z.strictObject({ from: z.string(), expected: z.string() });
const fixture = z.strictObject({
	schemaVersion: z.literal(1),
	edgeCount: z.literal(20),
	refusalCount: z.literal(17),
	states: z.record(z.string(), z.string()),
	vectors: z.array(
		z.union([
			vector.extend({ eventJson: z.string() }),
			vector.extend({ reservationJson: z.string() }),
		]),
	),
});
function decode(bytes: string | undefined): unknown {
	if (!bytes) throw new Error('Missing vector state');
	const value = z.json().parse(JSON.parse(bytes));
	expect(canonicalJson(value)).toBe(bytes);
	return value;
}
it('matches the exact state or refusal of every pinned transition and reservation', async () => {
	const bytes = await readFile(
		new URL(
			'../../contract-fixtures/dual-slot-kek-transitions/' + provenance.file,
			import.meta.url,
		),
	);
	expect(createHash('sha256').update(bytes).digest('hex')).toBe(provenance.sha256);
	const data = fixture.parse(JSON.parse(bytes.toString('utf8')));
	const edges = new Set<string>();
	const refusals = new Set<string>();
	for (const item of data.vectors) {
		const state = kekStateSchema.parse(decode(data.states[item.from]));
		const event = 'eventJson' in item ? kekTransitionSchema.parse(decode(item.eventJson)) : null;
		const result =
			'reservationJson' in item
				? authorizeKekReservation(state, reservationSchema.parse(decode(item.reservationJson)))
				: event && transitionDualSlotKek(state, event);
		const expected = data.states[item.expected];
		expect(result, item.from + ' → ' + item.expected).toEqual(
			expected ? decode(expected) : item.expected,
		);
		if (typeof result === 'string') {
			if (result !== 'authorized') refusals.add(result);
		} else if (result && event) edges.add([state.phase, event.kind, result.phase].join('/'));
	}
	expect(edges.size).toBe(data.edgeCount);
	expect(edges).toEqual(new Set(dualSlotKekTransitions.map((edge) => edge.join('/'))));
	expect(refusals.size).toBe(data.refusalCount);
	expect(refusals).toEqual(new Set(dualSlotRefusalTags));
});

it('binds exact bytes to the durable identity and refuses role-bearing or colliding slots', async () => {
	const crypto = bindSignInWebCrypto({
		subtle: webcrypto.subtle,
		isBuffer: (v): v is ArrayBuffer => v instanceof ArrayBuffer,
		randomBytes: (n) => new Uint8Array(n).fill(1),
	});
	const entry = {
		generation: 1,
		kek_id: '019f0000-0000-7000-8000-000000000001',
		key_b64url: 'A'.repeat(43),
	};
	const identity = await identifyKek('slotA', entry, crypto);
	expect(identity.fingerprintB64url).toBe(
		createHash('sha512')
			.update('switchboard/kek-id/v1\0sign-in\0' + entry.kek_id)
			.update(Buffer.from([0, 0, 0, 1]))
			.update(Buffer.alloc(32))
			.digest('base64url'),
	);
	const dbIdentity = '019f0000-0000-7000-8000-000000000002';
	const { row } = await sealSignInSigningSeed({
		authorizedWriteSlot: entry,
		kid: '019f0000-0000-7000-8000-000000000003',
		dbIdentity,
		pqCrypto: crypto,
	});
	const bindings = await parseSignInDualSlotBindings(
		{ slotA: { ...entry, key_b64url: Buffer.alloc(32, 2).toString('base64url') } },
		crypto,
	);
	expect(
		await unwrapAndDeriveSignInKey({
			expectedDbIdentity: dbIdentity,
			row,
			bindings,
			readableIdentities: [identity],
			pqCrypto: crypto,
		}),
	).toMatchObject({
		ok: false,
		reason: 'material-identity-mismatch',
		failedStage: 'kek-lookup-attempted',
	});
	expect(
		await parseSignInDualSlotBindings(
			{ slotA: [entry], slotB: { ...entry, role: 'write' } },
			crypto,
		),
	).toMatchObject({ slotA: { kind: 'malformed' }, slotB: { kind: 'malformed' } });
	expect(await parseSignInDualSlotBindings({ slotA: entry, slotB: entry }, crypto)).toEqual({
		slotA: { kind: 'malformed', reason: 'DuplicateKekId' },
		slotB: { kind: 'malformed', reason: 'DuplicateKekId' },
	});
});
