import type { ResolveHostAddresses } from '@agent-collaboration/tool-vault-core';
import { z } from 'zod';

/**
 * Workers have no socket-level DNS API, so the Vault resolves a pinned host over DNS-over-HTTPS
 * (the JSON API) before the outbound guard lets a credential go. Both A and AAAA answers are
 * collected; the guard refuses the host unless every address is public.
 *
 * Known limit: a Worker `fetch` resolves the host again itself, so the address checked here is
 * not pinned to the connection. Cloudflare's runtime does not connect to private networks, which
 * bounds that rebinding window; the Node host pins the checked address to the socket.
 */
export const dnsJsonResolverOrigin = 'https://cloudflare-dns.com/dns-query';

const dnsJsonAnswerSchema = z.object({
	Status: z.number().int(),
	Answer: z.array(z.object({ type: z.number().int(), data: z.string() })).optional(),
});

const addressRecordTypes = { A: 1, AAAA: 28 } as const;

export function createDnsJsonHostResolution(
	fetchResolver: (request: Request) => Promise<Response>,
): ResolveHostAddresses {
	async function query(
		hostname: string,
		recordType: keyof typeof addressRecordTypes,
		signal: AbortSignal,
	): Promise<readonly string[]> {
		const url = new URL(dnsJsonResolverOrigin);
		url.searchParams.set('name', hostname);
		url.searchParams.set('type', recordType);
		const response = await fetchResolver(
			new Request(url, { headers: { accept: 'application/dns-json' }, signal }),
		);
		if (response.status !== 200) {
			await response.body?.cancel();
			throw new Error(`DNS resolver answered ${String(response.status)}`);
		}
		const answer = dnsJsonAnswerSchema.parse(await response.json());
		if (answer.Status !== 0) return [];
		return (answer.Answer ?? [])
			.filter((record) => record.type === addressRecordTypes[recordType])
			.map((record) => record.data);
	}
	return async (hostname, signal) => {
		const [ipv4, ipv6] = await Promise.all([
			query(hostname, 'A', signal),
			query(hostname, 'AAAA', signal),
		]);
		return [...ipv4, ...ipv6];
	};
}
