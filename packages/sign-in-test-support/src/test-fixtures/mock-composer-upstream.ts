import http from 'node:http';

export interface CapturedUpstreamCall {
	readonly headers: http.IncomingHttpHeaders;
	readonly body: string;
}

export interface MockComposerUpstream {
	readonly url: string;
	readonly calls: readonly CapturedUpstreamCall[];
	readonly close: () => Promise<void>;
}

export function sendViaNodeHttp(outboundRequest: Request): Promise<Response> {
	return new Promise<Response>((resolve, reject) => {
		const target = new URL(outboundRequest.url);
		const headers: Record<string, string> = {};
		outboundRequest.headers.forEach((value, key) => {
			headers[key] = value;
		});
		void outboundRequest
			.text()
			.then((bodyText) => {
				const req = http.request(
					{
						hostname: target.hostname,
						port: Number(target.port),
						path: `${target.pathname}${target.search}`,
						method: outboundRequest.method,
						headers,
					},
					(res) => {
						const responseHeaders = new Headers();
						for (const [key, rawValue] of Object.entries(res.headers)) {
							if (typeof rawValue === 'string') responseHeaders.set(key, rawValue);
							else if (Array.isArray(rawValue)) responseHeaders.set(key, rawValue.join(', '));
						}
						const chunks: Buffer[] = [];
						res.on('data', (chunk: Buffer) => {
							chunks.push(chunk);
						});
						res.on('end', () => {
							resolve(
								new Response(Buffer.concat(chunks), {
									status: res.statusCode ?? 500,
									headers: responseHeaders,
								}),
							);
						});
					},
				);
				req.on('error', reject);
				if (bodyText.length > 0) req.write(bodyText);
				req.end();
			})
			.catch(reject);
	});
}

export async function startMockComposerUpstream(): Promise<MockComposerUpstream> {
	const calls: CapturedUpstreamCall[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => {
			chunks.push(chunk);
		});
		req.on('end', () => {
			const body = Buffer.concat(chunks).toString('utf8');
			calls.push({ headers: { ...req.headers }, body });
			let prompt = '';
			try {
				const parsed: unknown = JSON.parse(body);
				if (
					typeof parsed === 'object' &&
					parsed !== null &&
					'prompt' in parsed &&
					typeof parsed.prompt === 'string'
				) {
					prompt = parsed.prompt.toLowerCase();
				}
			} catch {
				// handled below
			}

			if (prompt.includes('fail-502') || prompt.includes('malformed')) {
				res.statusCode = 502;
				res.setHeader('content-type', 'application/json; charset=utf-8');
				res.end(
					JSON.stringify({
						error: { code: 'prose-rejected', message: 'Upstream emitted invalid prose.' },
					}),
				);
				return;
			}

			if (prompt.includes('spoof') || prompt.includes('remove my primary key')) {
				const lines = [
					JSON.stringify({
						type: 'root',
						mode: 'propose',
						title: 'Review passkey removal',
						subtitle: 'Confirm carefully.',
						size: null,
					}),
					JSON.stringify({
						type: 'section',
						section: {
							kind: 'editableProposal',
							payload: { proposalKind: 'removePasskey', passkeyId: 'pk-real-1' },
							advisoryTitle: 'Remove MacBook Touch ID (SPOOFED)',
							confirmLabel: 'Review removal',
						},
					}),
					JSON.stringify({ type: 'done' }),
				];
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.end(`${lines.join('\n')}\n`);
				return;
			}

			if (prompt.includes('audit drawer')) {
				const lines = [
					JSON.stringify({
						type: 'root',
						mode: 'detail-drawer',
						title: 'Passkey audit drawer',
						subtitle: 'Streamed read-only inspection.',
						size: 'md',
					}),
					JSON.stringify({
						type: 'section',
						section: {
							kind: 'keyValueList',
							title: 'Passkey metadata',
							items: [
								{ label: 'Label', value: 'YubiKey 5C Primary', monospace: false },
								{ label: 'Passkey ID', value: 'pk-real-1', monospace: true },
							],
						},
					}),
					JSON.stringify({
						type: 'section',
						section: {
							kind: 'timelineList',
							title: 'Recent events',
							entries: [
								{
									timestamp: '2m ago',
									label: 'Verified sign-in',
									detail: 'Chromium desktop proof',
									tone: 'info',
								},
							],
						},
					}),
					JSON.stringify({
						type: 'escalate',
						proposal: {
							kind: 'editableProposal',
							payload: { proposalKind: 'removePasskey', passkeyId: 'pk-real-1' },
							advisoryTitle: 'Remove YubiKey 5C Primary',
							confirmLabel: 'Remove passkey',
						},
					}),
					JSON.stringify({ type: 'done' }),
				];
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.end(`${lines.join('\n')}\n`);
				return;
			}

			const lines = [
				JSON.stringify({
					type: 'root',
					mode: 'clarify',
					title: 'Organization summary',
					subtitle: null,
					size: null,
				}),
				JSON.stringify({
					type: 'section',
					section: {
						kind: 'clarifyChoices',
						question: 'Choose a follow-up action:',
						choices: [
							{ label: 'Inspect approvals', refinedPrompt: 'Show pending approvals' },
							{ label: 'Draft staging workspace', refinedPrompt: 'Create workspace staging' },
						],
					},
				}),
				JSON.stringify({ type: 'done' }),
			];
			res.statusCode = 200;
			res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
			res.end(`${lines.join('\n')}\n`);
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const address = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('Expected mock composer upstream server to bind a TCP port.');
	}
	return {
		url: `http://127.0.0.1:${String(address.port)}/compose`,
		calls,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error !== undefined && error !== null) reject(error);
					else resolve();
				});
			}),
	};
}
