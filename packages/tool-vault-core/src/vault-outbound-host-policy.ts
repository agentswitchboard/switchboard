import { normalizeAllowedHosts } from '#tool-vault-core/vault-store-port';

/**
 * Where a credential-bearing request may go (spec E9): HTTPS only, no credentials in the URL,
 * never a private, loopback, link-local, shared, multicast or reserved address, never a local
 * or internal name, and only to a host pinned in the account's `allowed_hosts`. Literal
 * addresses are judged after WHATWG URL normalization, so decimal, octal and hex IPv4 spellings
 * and IPv4-mapped IPv6 forms are caught in their canonical form.
 */
export type OutboundUrlRefusal =
	| 'invalid_url'
	| 'blocked_scheme'
	| 'blocked_url_credentials'
	| 'blocked_private_address'
	| 'blocked_internal_name'
	| 'blocked_host';

export type OutboundUrlDecision =
	| { readonly ok: true; readonly url: URL; readonly targetHost: string }
	| { readonly ok: false; readonly reason: OutboundUrlRefusal };

/** `[network, prefix length]` IPv4 ranges never reachable from Vault. */
const blockedIpv4Ranges: readonly (readonly [string, number])[] = [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
];

const blockedNameSuffixes = ['.localhost', '.internal', '.local'] as const;

function parseIpv4(text: string): number | null {
	const parts = text.split('.');
	if (parts.length !== 4) {
		return null;
	}
	let value = 0;
	for (const part of parts) {
		if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(part) || Number(part) > 255) {
			return null;
		}
		value = value * 256 + Number(part);
	}
	return value;
}

function ipv4InRange(address: number, network: string, prefixLength: number): boolean {
	const networkValue = parseIpv4(network);
	if (networkValue === null) {
		return false;
	}
	const blockSize = 2 ** (32 - prefixLength);
	return Math.floor(address / blockSize) === Math.floor(networkValue / blockSize);
}

export function isBlockedIpv4(address: number): boolean {
	return blockedIpv4Ranges.some(([network, prefixLength]) =>
		ipv4InRange(address, network, prefixLength),
	);
}

/** Parses one side of a `::` split into 16-bit groups; `null` if any group is malformed. */
function parseIpv6Groups(half: string | undefined): number[] | null {
	if (half === undefined || half === '') {
		return [];
	}
	const groups = half.split(':');
	return groups.every((group) => /^[0-9a-f]{1,4}$/u.test(group))
		? groups.map((group) => Number.parseInt(group, 16))
		: null;
}

/** Expands an IPv6 literal (without brackets) to eight 16-bit groups; `null` if malformed. */
export function parseIpv6(text: string): readonly number[] | null {
	let source = text.toLowerCase();
	const embeddedIpv4 = /(\d+\.\d+\.\d+\.\d+)$/u.exec(source)?.[1];
	if (embeddedIpv4 !== undefined) {
		const value = parseIpv4(embeddedIpv4);
		if (value === null) {
			return null;
		}
		source = `${source.slice(0, -embeddedIpv4.length)}${Math.floor(value / 65536).toString(16)}:${(value % 65536).toString(16)}`;
	}
	const halves = source.split('::');
	if (halves.length > 2) {
		return null;
	}
	const head = parseIpv6Groups(halves[0]);
	const tail = parseIpv6Groups(halves[1]);
	if (head === null || tail === null) {
		return null;
	}
	if (halves.length === 1) {
		return head.length === 8 ? head : null;
	}
	const missing = 8 - head.length - tail.length;
	return missing < 1 ? null : [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

export function isBlockedIpv6(groups: readonly number[]): boolean {
	const [first = 0, second = 0, third, fourth, fifth, sixth = 0] = groups;
	const firstFiveZero = groups.slice(0, 5).every((group) => group === 0);
	if (firstFiveZero && (sixth === 0 || sixth === 0xffff)) {
		// ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped).
		return true;
	}
	if (first === 0 && second === 0 && third === 0 && fourth === 0 && fifth === 0xffff && sixth === 0)
		return true; // SIIT
	if (first === 0x0100 && second === 0 && third === 0 && fourth === 0) return true; // discard-only
	if (first === 0x2001 && (second & 0xfe00) === 0) return true; // IETF assignments, including Teredo
	if (first === 0x2002) return true; // 6to4
	if ((first & 0xffc0) === 0xfec0) return true; // site-local
	if (first === 0x0064 && second === 0xff9b) return true; // 64:ff9b::/32 includes both NAT64 prefixes
	if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
	if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
	if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
	return first === 0x2001 && second === 0x0db8; // 2001:db8::/32 documentation
}

/**
 * Judges one address a resolver returned (or a literal host): `true` when it is malformed or in
 * any blocked IPv4 or IPv6 range, IPv4-mapped forms included. Fail-closed: anything that does
 * not parse as an address is blocked.
 */
export function isBlockedIpAddress(address: string): boolean {
	const ipv4 = parseIpv4(address);
	if (ipv4 !== null) {
		return isBlockedIpv4(ipv4);
	}
	const unbracketed =
		address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
	if (!unbracketed.includes(':')) {
		return true;
	}
	const groups = parseIpv6(unbracketed);
	return groups === null || isBlockedIpv6(groups);
}

function isBlockedHostname(hostname: string): OutboundUrlRefusal | null {
	if (hostname.startsWith('[') && hostname.endsWith(']')) {
		return isBlockedIpAddress(hostname) ? 'blocked_private_address' : null;
	}
	const ipv4 = parseIpv4(hostname);
	if (ipv4 !== null) {
		return isBlockedIpv4(ipv4) ? 'blocked_private_address' : null;
	}
	const name = hostname.replace(/\.$/u, '');
	if (name === 'localhost' || blockedNameSuffixes.some((suffix) => name.endsWith(suffix))) {
		return 'blocked_internal_name';
	}
	return null;
}

/** Decides whether `rawUrl` may receive a credential-bearing request for these pinned hosts. */
export function decideOutboundUrl(
	rawUrl: string,
	allowedHosts: readonly string[],
): OutboundUrlDecision {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return { ok: false, reason: 'invalid_url' };
	}
	if (url.protocol !== 'https:') {
		return { ok: false, reason: 'blocked_scheme' };
	}
	if (url.username !== '' || url.password !== '') {
		return { ok: false, reason: 'blocked_url_credentials' };
	}
	const blocked = isBlockedHostname(url.hostname.toLowerCase());
	if (blocked !== null) {
		return { ok: false, reason: blocked };
	}
	const targetHost = url.host.toLowerCase();
	if (!normalizeAllowedHosts(allowedHosts).includes(targetHost)) {
		return { ok: false, reason: 'blocked_host' };
	}
	return { ok: true, url, targetHost };
}
