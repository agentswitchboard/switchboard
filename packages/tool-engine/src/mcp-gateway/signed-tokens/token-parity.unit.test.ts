import { createHash, createHmac } from 'node:crypto';

import * as legacyBearer from 'legacy-mcp-portal/portal-auth/agent-bearer-token';
import * as legacyApproval from 'legacy-mcp-portal/portal-auth/hmac-token';
import { describe, it, expect } from 'vitest';

import { createInMemoryApprovalTokenUse } from '#mcp-gateway/call-approvals/approval-token-use';
import * as bearer from '#mcp-gateway/signed-tokens/agent-bearer-tokens';
import * as approval from '#mcp-gateway/signed-tokens/approval-token-signing';

const key = Buffer.from(Array.from({ length: 32 }, (_, index) => index));

function mac(input: string): string {
	return createHmac('sha512', key).update(input).digest('base64url');
}

describe('SHA-512 token bytes on Web Crypto', () => {
	it.each(['agent-a', '☃:你好\nagent'])(
		'binds bearer tokens to the audience and agent %s',
		async (agentId): Promise<void> => {
			const props = { agentId, credentialVersion: 7, masterKey: key };
			expect(await bearer.deriveAgentBearerToken(props)).toBe(
				mac('mcp-proxy:agent:' + agentId + ':v7'),
			);
			const fingerprint = await bearer.formatMasterKeyFingerprint(key);
			expect(fingerprint).toBe('sha512:' + createHash('sha512').update(key).digest('base64url'));
			expect(fingerprint).toMatch(/^sha512:[A-Za-z0-9_-]{86}$/u);
			expect(fingerprint).not.toBe(legacyBearer.formatMasterKeyFingerprint(key));
			expect(bearer.decodePortalMasterKey(key.toString('base64url'))).toEqual(new Uint8Array(key));
			await Promise.all(
				['mcp-proxy:agent', 'standalone:☃'].map(async (audience): Promise<void> => {
					const scoped = { ...props, audience };
					const token = mac(audience + ':' + agentId + ':v7');
					expect(await bearer.deriveAudienceScopedAgentBearerToken(scoped)).toBe(token);
					const legacy = legacyBearer.deriveAudienceScopedAgentBearerToken(scoped);
					const verify = (
						authorizationHeader: string | undefined,
					): Promise<bearer.VerifyAgentBearerAuthorizationResult> =>
						bearer.verifyAudienceScopedAgentBearerAuthorization({ ...scoped, authorizationHeader });
					expect(await verify('Bearer ' + token)).toEqual({ ok: true });
					expect(await verify(undefined)).toEqual({ ok: false, reason: 'missing' });
					expect(await verify('Basic nope')).toEqual({ ok: false, reason: 'malformed' });
					expect(await verify('Bearer ' + token + ' extra')).toEqual({
						ok: false,
						reason: 'malformed',
					});
					await Promise.all(
						[legacy, token.slice(1), token + '=', '?????'].map(async (candidate): Promise<void> => {
							expect(await verify('Bearer ' + candidate)).toEqual({
								ok: false,
								reason: 'signature-mismatch',
							});
						}),
					);
				}),
			);
		},
	);
	it.each([
		{ z: ['☃', '\n"\\'], a: { b: true, a: null } },
		{ a: 1, z: 2 },
	])(
		'binds approval bytes and rejects legacy signatures and argument hashes for %j',
		async (args): Promise<void> => {
			const call = {
				namespace: 'tools/你好',
				toolName: 'echo',
				argumentsHash: await approval.hashCallArguments(args),
			};
			const props = {
				key,
				agentId: 'agent:☃',
				calls: [call],
				issuedAtMs: 100,
				expiresAtMs: 10000,
				jti: 'fixed-☃',
			};
			const payload = Buffer.from(
				JSON.stringify({
					agentId: props.agentId,
					calls: [
						{
							argumentsHash: call.argumentsHash,
							namespace: call.namespace,
							toolName: call.toolName,
						},
					],
					exp: 10000,
					iat: 100,
					jti: props.jti,
				}),
			).toString('base64url');
			expect(await approval.signApprovalToken(props)).toBe(
				payload + '.' + mac('mcp-portal:approval\0' + payload),
			);
			await Promise.all(
				['mcp-portal:approval', 'other:audience'].map(async (audience): Promise<void> => {
					const scoped = { ...props, audience };
					const token = await approval.signAudienceScopedApprovalToken(scoped);
					expect(token).toBe(payload + '.' + mac(audience + '\0' + payload));
					const consumeTokenId = createInMemoryApprovalTokenUse({ now: () => 1000 });
					const verified = { ...scoped, token, nowMs: 1000, consumeTokenId };
					const legacy = legacyApproval.signAudienceScopedApprovalToken(scoped);
					expect(
						await approval.verifyAudienceScopedApprovalToken({ ...verified, token: legacy }),
					).toEqual({ ok: false, reason: 'signature-mismatch' });
					const shortCalls = [{ ...call, argumentsHash: legacyApproval.hashCallArguments(args) }];
					await expect(
						approval.signAudienceScopedApprovalToken({ ...scoped, calls: shortCalls }),
					).rejects.toThrow();
					const shortPayload = Buffer.from(
						JSON.stringify({
							agentId: props.agentId,
							calls: shortCalls,
							exp: 10000,
							iat: 100,
							jti: props.jti,
						}),
					).toString('base64url');
					const shortToken = shortPayload + '.' + mac(audience + '\0' + shortPayload);
					expect(
						await approval.verifyAudienceScopedApprovalToken({
							...verified,
							calls: shortCalls,
							token: shortToken,
						}),
					).toEqual({ ok: false, reason: 'malformed' });
					expect(await approval.verifyAudienceScopedApprovalToken(verified)).toEqual({ ok: true });
					expect(await approval.verifyAudienceScopedApprovalToken(verified)).toEqual({
						ok: false,
						reason: 'replayed',
					});
				}),
			);
		},
	);
	it('requires a successful awaited use record, rejecting absent, malformed and failed answers', async () => {
		const props = { key, agentId: 'a', calls: [], issuedAtMs: 0, expiresAtMs: 10000, jti: 'j' };
		const token = await approval.signApprovalToken(props);
		await Promise.all(
			[undefined, null, {}, { ok: 'yes' }, { ok: 1 }, { ok: false, reason: 'replayed' }].map(
				async (response) => {
					const input = {
						...props,
						token,
						nowMs: 1,
						consumeTokenId: async () => ({ ok: true as const }),
					};
					Reflect.set(input, 'consumeTokenId', async () => response);
					expect((await approval.verifyApprovalToken(input)).ok).toBe(false);
				},
			),
		);
		const input = {
			...props,
			token,
			nowMs: 1,
			consumeTokenId: async () => ({ ok: true as const }),
		};
		Reflect.deleteProperty(input, 'consumeTokenId');
		expect(await approval.verifyApprovalToken(input)).toEqual({
			ok: false,
			reason: 'replay-store-unavailable',
		});
	});
});
