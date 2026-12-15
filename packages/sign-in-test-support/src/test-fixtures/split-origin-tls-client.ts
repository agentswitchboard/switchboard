import { request as httpsRequest } from 'node:https';

interface SplitOriginTlsRequest {
	readonly method?: 'GET' | 'POST';
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: string;
}

/** Connects to loopback while using the fixture hostname for TLS identity and HTTP Host. */
export function createSplitOriginTlsClient(props: {
	readonly port: number;
	readonly certificate: string;
}): (
	hostname: string,
	pathname: string,
	init?: SplitOriginTlsRequest,
) => Promise<{ readonly status: number; readonly body: string }> {
	return (hostname, pathname, init = {}) =>
		new Promise((resolve, reject) => {
			const request = httpsRequest(
				{
					hostname: '127.0.0.1',
					port: props.port,
					servername: hostname,
					ca: props.certificate,
					path: pathname,
					method: init.method ?? 'GET',
					headers: { ...init.headers, host: `${hostname}:${String(props.port)}` },
				},
				(response) => {
					const chunks: Buffer[] = [];
					response.on('data', (chunk: Buffer) => chunks.push(chunk));
					response.once('end', () =>
						resolve({
							status: response.statusCode ?? 0,
							body: Buffer.concat(chunks).toString('utf8'),
						}),
					);
				},
			);
			request.once('error', reject);
			request.end(init.body);
		});
}
