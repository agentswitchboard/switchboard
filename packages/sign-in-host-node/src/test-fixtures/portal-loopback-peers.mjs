// Only preloaded in the smoke child. Model public DNS and the provider network
// at Node's transport boundary. No daemon setting can enable a local Vault target.
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const ports = new Map([
	['identity.example.invalid', process.env.SMOKE_IDENTITY_PORT],
	['api.linear.example', process.env.SMOKE_MCP_PORT],
]);
const lookup = dns.lookup;
dns.lookup = async (name, options) =>
	ports.has(name) ? [{ address: '93.184.216.34', family: 4 }] : lookup(name, options);
https.request = (options, reply) => {
	const port = ports.get(options.hostname);
	if (!port || options.servername !== options.hostname || typeof options.lookup !== 'function')
		throw new Error('Unexpected outbound destination');
	return http.request(
		{
			hostname: '127.0.0.1',
			port,
			method: options.method,
			path: options.path,
			headers: options.headers,
			signal: options.signal,
			agent: false,
		},
		reply,
	);
};
syncBuiltinESMExports();
