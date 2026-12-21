import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	signAudienceScopedApprovalToken,
	hashCallArguments,
	verifyAudienceScopedApprovalToken,
} from '#mcp-gateway/signed-tokens/approval-token-signing';

it('binds the audience, ordered call fields, key, agent, and expiry', async () => {
	await hegel.testAsync(
		async (tc) => {
			const value = tc.draw(generators.integers({ minValue: 1, maxValue: 100000 }));
			const issuedAtMs = tc.draw(generators.integers({ minValue: 0, maxValue: 100000 }));
			const lifetime = tc.draw(generators.integers({ minValue: 1, maxValue: 10000 }));
			tc.note(`value=${value} issued=${issuedAtMs} lifetime=${lifetime}`);
			const key = new Uint8Array(32).fill(17);
			const calls = [
				{
					namespace: `namespace-${value}`,
					toolName: 'first',
					argumentsHash: await hashCallArguments({ value }),
				},
				{
					namespace: 'other',
					toolName: 'second',
					argumentsHash: await hashCallArguments({ other: value }),
				},
			];
			const expiresAtMs = issuedAtMs + lifetime;
			const signed = {
				key,
				audience: `audience-${value}`,
				agentId: `agent-${value}`,
				calls,
				issuedAtMs,
				expiresAtMs,
				jti: '018f0000-0000-7000-8000-000000000001',
			};
			const token = await signAudienceScopedApprovalToken(signed);
			const input = {
				...signed,
				token,
				nowMs: expiresAtMs - 1,
				consumeTokenId: async () => ({ ok: true as const }),
			};
			expect(await verifyAudienceScopedApprovalToken(input)).toEqual({ ok: true });
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, maxLifetimeMs: lifetime }),
			).toEqual({ ok: true });
			expect(await verifyAudienceScopedApprovalToken({ ...input, nowMs: expiresAtMs })).toEqual({
				ok: false,
				reason: 'expired',
			});
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, maxLifetimeMs: lifetime - 1 }),
			).toEqual({ ok: false, reason: 'ttl-exceeded' });
			expect(
				await verifyAudienceScopedApprovalToken({
					...input,
					audience: `${input.audience}-changed`,
				}),
			).toEqual({ ok: false, reason: 'signature-mismatch' });
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, key: new Uint8Array(32).fill(18) }),
			).toEqual({ ok: false, reason: 'signature-mismatch' });
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, agentId: `${input.agentId}-changed` }),
			).toEqual({ ok: false, reason: 'agent-mismatch' });
			const first = calls[0];
			const second = calls[1];
			if (first === undefined || second === undefined) throw new Error('Missing calls');
			await Promise.all(
				[
					[second, first],
					[{ ...first, namespace: `${first.namespace}-changed` }, second],
					[{ ...first, toolName: 'changed' }, second],
					[{ ...first, argumentsHash: 'changed' }, second],
					[first],
				].map(async (changed) => {
					expect(await verifyAudienceScopedApprovalToken({ ...input, calls: changed })).toEqual({
						ok: false,
						reason: 'call-mismatch',
					});
				}),
			);
		},
		{ testCases: 500, seed: 20261117, derandomize: true, database: hegel.Database.disabled },
	);
});

it('matches a frozen HMAC-SHA512 audience-scoped token vector', async () => {
	const token = await signAudienceScopedApprovalToken({
		key: new Uint8Array(32).fill(17),
		audience: 'audience',
		agentId: 'agent',
		calls: [],
		issuedAtMs: 100,
		expiresAtMs: 200,
		jti: '018f0000-0000-7000-8000-000000000001',
	});
	expect(token).toBe(
		'eyJhZ2VudElkIjoiYWdlbnQiLCJjYWxscyI6W10sImV4cCI6MjAwLCJpYXQiOjEwMCwianRpIjoiMDE4ZjAwMDAtMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0.GCxqvv3Vd_HTimaySyq4hM-gsiFmEBY4-5brk9VYOgsxmwjZnROM1raeAhuvYRt4ttqmIKqUV3Wydi3w859xsw',
	);
});

it('binds generated keys and variable batches with adversarial identity and digest strings', async () => {
	await hegel.testAsync(
		async (tc) => {
			const content = generators.text({
				alphabet: 'abcXYZ09.:/%_-é雪\\"\n',
				minSize: 1,
				maxSize: 80,
			});
			const audience = tc.draw(
				generators.text({ alphabet: 'abcXYZ09.:/%_-é雪', minSize: 1, maxSize: 80 }),
			);
			const agentId = tc.draw(content);
			const key = Uint8Array.from(
				tc.draw(
					generators.arrays(generators.integers({ minValue: 0, maxValue: 255 }), {
						minSize: 16,
						maxSize: 64,
					}),
				),
			);
			const count = tc.draw(generators.integers({ minValue: 0, maxValue: 5 }));
			const calls = await Promise.all(
				Array.from({ length: count }, async () => ({
					namespace: tc.draw(content),
					toolName: tc.draw(content),
					argumentsHash: await hashCallArguments(tc.draw(content)),
				})),
			);
			const lifetime = tc.draw(generators.integers({ minValue: 1, maxValue: 10000 }));
			tc.note(
				`audience=${JSON.stringify(audience)} agent=${JSON.stringify(agentId)} key=${JSON.stringify(Array.from(key))} calls=${JSON.stringify(calls)} lifetime=${lifetime}`,
			);
			const props = {
				key,
				audience,
				agentId,
				calls,
				issuedAtMs: 100,
				expiresAtMs: 100 + lifetime,
				jti: '018f0000-0000-7000-8000-000000000001',
			};
			const token = await signAudienceScopedApprovalToken(props);
			const input = {
				...props,
				token,
				nowMs: 99 + lifetime,
				consumeTokenId: async () => ({ ok: true as const }),
			};
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, maxLifetimeMs: lifetime }),
			).toEqual({ ok: true });
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, maxLifetimeMs: lifetime - 1 }),
			).toEqual({ ok: false, reason: 'ttl-exceeded' });
			expect(
				await verifyAudienceScopedApprovalToken({
					...input,
					calls: [...calls, { namespace: 'x', toolName: 'x', argumentsHash: 'x' }],
				}),
			).toEqual({ ok: false, reason: 'call-mismatch' });
			const wrongKey = key.slice();
			wrongKey[0] = (wrongKey[0] ?? 0) ^ 1;
			expect(await verifyAudienceScopedApprovalToken({ ...input, key: wrongKey })).toEqual({
				ok: false,
				reason: 'signature-mismatch',
			});
			expect(
				await verifyAudienceScopedApprovalToken({ ...input, nowMs: props.expiresAtMs }),
			).toEqual({ ok: false, reason: 'expired' });
			await expect(
				signAudienceScopedApprovalToken({ ...props, audience: ` ${audience}` }),
			).rejects.toThrow();
			await expect(
				signAudienceScopedApprovalToken({ ...props, audience: `${audience}\0` }),
			).rejects.toThrow();
		},
		{ testCases: 500, seed: 20261117, derandomize: true, database: hegel.Database.disabled },
	);
});
