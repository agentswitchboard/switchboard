import { describe, expect, it } from 'vitest';

import { decideOutboundUrl, isBlockedIpAddress } from '#tool-vault-core/vault-outbound-host-policy';

describe('decideOutboundUrl', () => {
	it('allows an HTTPS URL on a pinned public host', () => {
		// Act
		const decision = decideOutboundUrl('https://API.Linear.example/mcp?x=1', [
			'api.linear.example',
		]);

		// Assert
		expect(decision.ok && decision.targetHost).toBe('api.linear.example');
	});

	it.each([
		['plain HTTP', 'http://api.linear.example/mcp', 'blocked_scheme'],
		['a websocket scheme', 'wss://api.linear.example/mcp', 'blocked_scheme'],
		[
			'credentials in the URL',
			'https://user:pass@api.linear.example/mcp',
			'blocked_url_credentials',
		],
		['an unpinned host', 'https://api.github.example/mcp', 'blocked_host'],
		['a pinned host on another port', 'https://api.linear.example:8443/mcp', 'blocked_host'],
		['a lookalike suffix', 'https://api.linear.example.attacker.example/mcp', 'blocked_host'],
		['localhost', 'https://localhost/mcp', 'blocked_internal_name'],
		['a .localhost name', 'https://metadata.localhost/mcp', 'blocked_internal_name'],
		[
			'an .internal name',
			'https://metadata.google.internal/computeMetadata',
			'blocked_internal_name',
		],
		['a .local name', 'https://printer.local/mcp', 'blocked_internal_name'],
		['a trailing-dot localhost', 'https://localhost./mcp', 'blocked_internal_name'],
		['garbage', 'not a url', 'invalid_url'],
	] as const)('refuses %s', (_label, url, reason) => {
		// Act
		const decision = decideOutboundUrl(url, [
			'api.linear.example',
			'api.linear.example.attacker.example:1',
		]);

		// Assert
		expect(decision).toEqual({ ok: false, reason });
	});

	it.each([
		['IPv4 loopback', 'https://127.0.0.1/mcp'],
		['IPv4 loopback in decimal', 'https://2130706433/mcp'],
		['IPv4 loopback in hex', 'https://0x7f.0.0.1/mcp'],
		['RFC1918 10/8', 'https://10.20.30.40/mcp'],
		['RFC1918 172.16/12', 'https://172.31.255.255/mcp'],
		['RFC1918 192.168/16', 'https://192.168.1.1/mcp'],
		['link-local metadata', 'https://169.254.169.254/latest'],
		['CGNAT 100.64/10', 'https://100.100.0.1/mcp'],
		['this network 0/8', 'https://0.0.0.0/mcp'],
		['multicast', 'https://224.0.0.1/mcp'],
		['broadcast', 'https://255.255.255.255/mcp'],
		['IPv6 loopback', 'https://[::1]/mcp'],
		['IPv6 unspecified', 'https://[::]/mcp'],
		['IPv6 unique local fc00::/7', 'https://[fd12:3456::1]/mcp'],
		['IPv6 link-local fe80::/10', 'https://[fe80::1]/mcp'],
		['IPv4-mapped loopback', 'https://[::ffff:127.0.0.1]/mcp'],
		['IPv4-mapped public address', 'https://[::ffff:8.8.8.8]/mcp'],
		['IPv6 multicast', 'https://[ff02::1]/mcp'],
	] as const)('refuses %s even when the host is pinned', (_label, url) => {
		// Arrange: pin the literal itself so only the address policy can refuse it.
		const pinned = [new URL(url).host];

		// Act
		const decision = decideOutboundUrl(url, pinned);

		// Assert
		expect(decision).toEqual({ ok: false, reason: 'blocked_private_address' });
	});

	it.each([
		['public IPv4', 'https://8.8.8.8/mcp'],
		['public IPv6', 'https://[2606:4700::1111]/mcp'],
		['172.32 just outside 172.16/12', 'https://172.32.0.1/mcp'],
	] as const)('allows a pinned %s literal', (_label, url) => {
		// Act
		const decision = decideOutboundUrl(url, [new URL(url).host]);

		// Assert
		expect(decision.ok).toBe(true);
	});
});

describe('isBlockedIpAddress on resolver output', () => {
	it.each([
		['loopback IPv4', '127.0.0.1'],
		['RFC 1918 10/8', '10.0.0.5'],
		['metadata link-local', '169.254.169.254'],
		['CGNAT', '100.64.0.1'],
		['relay anycast', '192.88.99.1'],
		['discard-only', '100::1'],
		['SIIT', '::ffff:0:127.0.0.1'],
		['local NAT64', '64:ff9b:1::1'],
		['Teredo', '2001::1'],
		['benchmarking', '2001:2::1'],
		['protocol assignments upper bound', '2001:1ff:ffff::1'],
		['6to4', '2002:7f00:1::1'],
		['site-local', 'fec0::1'],
		['IPv6 loopback', '::1'],
		['bracketed IPv6 loopback', '[::1]'],
		['IPv4-mapped private', '::ffff:10.0.0.1'],
		['IPv6 unique local', 'fd00::5'],
		['IPv6 link-local with a zone id', 'fe80::1%en0'],
		['a hostname instead of an address', 'mcp.linear.app'],
		['an empty string', ''],
		['an out-of-range octet', '256.1.1.1'],
	] as const)('blocks %s', (_label, address) => {
		// Act
		const blocked = isBlockedIpAddress(address);

		// Assert
		expect(blocked).toBe(true);
	});

	it.each([
		['public IPv4', '93.184.216.34'],
		['Cloudflare DNS', '1.1.1.1'],
		['public IPv6', '2606:4700::1111'],
		['Cloudflare IPv6', '2606:4700:4700::1111'],
		['Google IPv6', '2001:4860:4860::8888'],
		['outside protocol assignments', '2001:200::1'],
	] as const)('allows %s', (_label, address) => {
		// Act
		const blocked = isBlockedIpAddress(address);

		// Assert
		expect(blocked).toBe(false);
	});
});
