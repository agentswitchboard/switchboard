import { describe, expect, it } from 'vitest';

import { decideApprovalTokenUse } from '#tool-host-core/workspace-authority/approval-token-use-rules';
import {
	approvalUseExpiryKey,
	encodeSortableFiniteNumber,
} from '#tool-host-core/workspace-authority/models/workspace-authority-state';
import { createVolatileAuthorityStore } from '#tool-host-core/workspace-authority/volatile-authority-store';
import { createWorkspaceAuthority } from '#tool-host-core/workspace-authority/workspace-authority';

const input = {
	tokenId: 'agent:token',
	expiresAtMs: 200,
	nowMs: 100,
	cap: 1024,
	existing: undefined,
	meta: undefined,
	expiredEntries: [],
};

describe('approval token use transitions', () => {
	it('refuses null metadata rather than treating corruption as an empty budget', () => {
		expect(() => decideApprovalTokenUse({ ...input, meta: null })).toThrow();
	});
	it('records first use with exact entry weight and index payload', () => {
		const decision = decideApprovalTokenUse(input);
		expect(decision).toEqual({
			result: { ok: true },
			deleteKeys: [],
			writeToken: { key: 'approval-use:agent:token', value: { expiresAtMs: 200, bytes: 17 } },
			writeExpiry: {
				key: 'approval-use-exp:c069000000000000:agent:token',
				value: { tokenId: 'agent:token', expiresAtMs: 200, bytes: 17 },
			},
			writeMeta: { key: 'approval-use-meta', value: { totalBytes: 17, count: 1 } },
		});
	});

	it('refuses a replay without changing or pruning the stored state', () => {
		const existing = { expiresAtMs: 200, bytes: 17 };
		expect(decideApprovalTokenUse({ ...input, existing })).toEqual({
			result: { ok: false, reason: 'replayed' },
		});
		expect(existing).toEqual({ expiresAtMs: 200, bytes: 17 });
	});

	it('allows reuse exactly at stored expiry and preserves acceptance of already-expired input', () => {
		const decision = decideApprovalTokenUse({
			...input,
			existing: { expiresAtMs: 100, bytes: 17 },
			meta: { totalBytes: 17, count: 1 },
		});
		expect(decision.result).toEqual({ ok: true });
		if (!('deleteKeys' in decision)) throw new Error('Expected a write');
		expect(decision.deleteKeys).toEqual([approvalUseExpiryKey(100, input.tokenId)]);
		expect(decision.writeMeta.value).toEqual({ totalBytes: 17, count: 1 });
		expect(decideApprovalTokenUse({ ...input, expiresAtMs: 99 }).result).toEqual({ ok: true });
	});

	it('deduplicates reclaim and avoids deleting a key overwritten at the same expiry', () => {
		const expired = {
			expiryKey: approvalUseExpiryKey(100, input.tokenId),
			tokenId: input.tokenId,
			expiresAtMs: 100,
			bytes: 17,
		};
		const decision = decideApprovalTokenUse({
			...input,
			expiresAtMs: 100,
			existing: { expiresAtMs: 100, bytes: 17 },
			meta: { totalBytes: 17, count: 1 },
			expiredEntries: [expired, expired],
		});
		if (!('deleteKeys' in decision)) throw new Error('Expected a write');
		expect(decision.deleteKeys).toEqual([]);
		expect(decision.writeMeta.value).toEqual({ totalBytes: 17, count: 1 });
		expect(() => decideApprovalTokenUse({ ...input, expiredEntries: [expired] })).toThrow(
			'underflow',
		);
	});

	it('admits exactly at the UTF8 byte cap and refuses one byte below it', () => {
		const unicode = { ...input, tokenId: 'é' };
		expect(decideApprovalTokenUse({ ...unicode, cap: 8 }).result).toEqual({ ok: true });
		expect(decideApprovalTokenUse({ ...unicode, cap: 7 })).toEqual({
			result: { ok: false, reason: 'replay-cache-full' },
		});
	});

	it('orders negative, zero, fractional and epoch expiry keys exactly', () => {
		const ordered = [
			-Number.MAX_VALUE,
			-1_800_000_000_000,
			-0.5,
			-Number.MIN_VALUE,
			-0,
			0,
			Number.MIN_VALUE,
			0.5,
			1_800_000_000_000,
			Number.MAX_VALUE,
		];
		const keys = ordered.map(encodeSortableFiniteNumber);
		expect(keys).toEqual(keys.toSorted());
		expect(encodeSortableFiniteNumber(-0)).toBe(encodeSortableFiniteNumber(0));
		for (const value of [NaN, Infinity, -Infinity])
			expect(() => encodeSortableFiniteNumber(value)).toThrow(RangeError);
	});

	it('refuses IDs past 1024 UTF-8 bytes before touching storage', async () => {
		const store = createVolatileAuthorityStore();
		const authority = createWorkspaceAuthority({ store, clock: { nowMs: () => 100 }, cap: 4096 });
		expect(await authority.consumeApprovalToken('é'.repeat(512), 200)).toEqual({ ok: true });
		await expect(authority.consumeApprovalToken('é'.repeat(513), 200)).rejects.toThrow(RangeError);
		expect(await store.read('approval-use-meta')).toEqual({ totalBytes: 1030, count: 1 });
	});
});
