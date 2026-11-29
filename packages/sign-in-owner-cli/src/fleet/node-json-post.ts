import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** A JSON POST's answer: its status, and its body parsed as JSON (null when it is not JSON). */
export interface JsonPostAnswer {
	readonly status: number;
	readonly body: unknown;
}

/** POSTs exactly these headers and this JSON text; nothing is added that a browser would send. */
export type PostJson = (
	url: string,
	init: { readonly headers: Readonly<Record<string, string>>; readonly body: string },
) => Promise<JsonPostAnswer>;

/** A mint answer is a token and a URL; anything near this size is not one. */
const maximumAnswerBytes = 64 * 1024;

/**
 * Node's own HTTP client for the CLI's person-link mint. Not `fetch`: undici's fetch always sets
 * `Sec-Fetch-Mode` (`lib/web/fetch/util.js` `appendFetchMetadata`, `headersList.set(
 * 'sec-fetch-mode', …)`), and sign-in's CLI mint refuses any `Sec-Fetch-*` or Origin as a browser
 * context (H3). This sends the caller's headers, plus only `host` and `content-length`.
 */
export const postJsonWithNodeHttp: PostJson = async (url, init) => {
	const address = new URL(url);
	const send = address.protocol === 'https:' ? httpsRequest : httpRequest;
	return new Promise<JsonPostAnswer>((resolve, reject): void => {
		const outgoing = send(
			address,
			{
				method: 'POST',
				headers: { ...init.headers, 'content-length': String(Buffer.byteLength(init.body)) },
			},
			(answer: IncomingMessage): void => {
				const chunks: Buffer[] = [];
				let length = 0;
				answer.on('data', (chunk: Buffer): void => {
					length += chunk.length;
					if (length > maximumAnswerBytes) {
						answer.destroy();
						reject(new Error('The mint answer is too large'));
						return;
					}
					chunks.push(chunk);
				});
				answer.on('error', reject);
				answer.on('end', (): void => {
					let body: unknown = null;
					try {
						body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
					} catch {
						body = null;
					}
					resolve({ status: answer.statusCode ?? 0, body });
				});
			},
		);
		outgoing.on('error', reject);
		outgoing.end(init.body);
	});
};
