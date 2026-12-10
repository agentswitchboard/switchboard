import http from 'node:http';

/**
 * The seeded passkeys' IDs: canonical UUIDv7s, as the passkey store requires of every stored row
 * (`storedPasskeyCredentialSchema`), so `/approvals`' enrollment read accepts them.
 */
export const MOCK_PRIMARY_PASSKEY_ID = '019a3dce-2000-7000-8000-000000000501';
export const MOCK_SECONDARY_PASSKEY_ID = '019a3dce-2000-7000-8000-000000000502';

export interface CapturedUpstreamCall {
	readonly headers: http.IncomingHttpHeaders;
	readonly body: string;
}

export type GatedCloseOutcome = 'client-closed' | 'late-written';

export interface GatedCloseResponseLike {
	readonly writableEnded: boolean;
	readonly writableFinished: boolean;
	readonly destroyed: boolean;
	once(event: 'close' | 'error', listener: () => void): unknown;
	end(chunk: string, callback: () => void): unknown;
}

export interface GatedCloseSettlement {
	readonly promise: Promise<GatedCloseOutcome>;
	readonly settleClosed: () => void;
}

export function bindGatedCloseSettlement(
	res: GatedCloseResponseLike,
	gate: Promise<void>,
	latePayload: string,
): GatedCloseSettlement {
	let settled = false;
	let resolveSettlement: ((outcome: GatedCloseOutcome) => void) | undefined;
	const promise = new Promise<GatedCloseOutcome>((resolve) => {
		resolveSettlement = resolve;
	});
	const settle = (outcome: GatedCloseOutcome): void => {
		if (settled) return;
		settled = true;
		resolveSettlement?.(outcome);
	};
	res.once('close', () => {
		settle(res.writableFinished ? 'late-written' : 'client-closed');
	});
	res.once('error', () => {
		settle('client-closed');
	});
	void gate.then(() => {
		if (res.writableEnded || res.destroyed) {
			settle('client-closed');
			return;
		}
		res.end(latePayload, () => {
			settle('late-written');
		});
	});
	return {
		promise,
		settleClosed: (): void => {
			settle('client-closed');
		},
	};
}

export interface MockComposerUpstream {
	readonly url: string;
	readonly calls: readonly CapturedUpstreamCall[];
	readonly releaseNextGate: () => void;
	readonly waitForGatedCloseSettlement: (signal?: AbortSignal) => Promise<GatedCloseOutcome>;
	readonly close: () => Promise<void>;
}

/**
 * True streaming Node HTTP fetch adapter: resolves as soon as response headers arrive
 * so browser/E2E proofs observe incremental NDJSON frames BEFORE upstream EOF.
 */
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
						let closed = false;
						const bodyStream = new ReadableStream<Uint8Array>({
							start(controller): void {
								const safeClose = (): void => {
									if (closed) return;
									closed = true;
									controller.close();
								};
								const safeError = (err: Error): void => {
									if (closed) return;
									closed = true;
									controller.error(err);
								};
								res.on('data', (chunk: Buffer) => {
									if (!closed) {
										controller.enqueue(new Uint8Array(chunk));
									}
								});
								res.on('end', safeClose);
								res.on('close', safeClose);
								res.on('error', safeError);
							},
							cancel(): void {
								closed = true;
								res.destroy();
								req.destroy();
							},
						});
						resolve(
							new Response(bodyStream, {
								status: res.statusCode ?? 500,
								headers: responseHeaders,
							}),
						);
					},
				);
				const onAbort = (): void => {
					req.destroy();
				};
				if (outboundRequest.signal.aborted) {
					onAbort();
				} else {
					outboundRequest.signal.addEventListener('abort', onAbort, { once: true });
				}
				req.on('error', reject);
				if (bodyText.length > 0) req.write(bodyText);
				req.end();
			})
			.catch(reject);
	});
}

export async function startMockComposerUpstream(): Promise<MockComposerUpstream> {
	const calls: CapturedUpstreamCall[] = [];
	const pendingGates: (() => void)[] = [];
	const activeResponses = new Set<http.ServerResponse>();
	const pendingGatedCloseSettlers = new Set<() => void>();
	let gatedCloseSettlementPromise: Promise<GatedCloseOutcome> = new Promise<GatedCloseOutcome>(
		(resolve) => {
			const settleInitial = (): void => {
				pendingGatedCloseSettlers.delete(settleInitial);
				resolve('client-closed');
			};
			pendingGatedCloseSettlers.add(settleInitial);
		},
	);

	const waitForGate = (): Promise<void> =>
		new Promise<void>((resolve) => {
			pendingGates.push(resolve);
		});

	const releaseNextGate = (): void => {
		const next = pendingGates.shift();
		next?.();
	};

	const server = http.createServer((req, res) => {
		activeResponses.add(res);
		res.once('close', () => {
			activeResponses.delete(res);
		});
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

			if (prompt.includes('gated drawer')) {
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.setHeader('cache-control', 'no-store');
				res.flushHeaders();
				const rootLine = JSON.stringify({
					type: 'root',
					mode: 'detail-drawer',
					title: 'Passkey gated audit',
					subtitle: 'Live progressive inspection.',
					size: 'md',
				});
				const sectionLine = JSON.stringify({
					type: 'section',
					section: {
						kind: 'keyValueList',
						title: 'Passkey metadata',
						items: [
							{ label: 'Label', value: 'YubiKey 5C Primary', monospace: false },
							{ label: 'Passkey ID', value: MOCK_PRIMARY_PASSKEY_ID, monospace: true },
						],
					},
				});
				const escalateLine = JSON.stringify({
					type: 'escalate',
					proposal: {
						kind: 'editableProposal',
						payload: { proposalKind: 'removePasskey', passkeyId: MOCK_PRIMARY_PASSKEY_ID },
						advisoryTitle: 'Remove YubiKey 5C Primary',
						confirmLabel: 'Remove passkey',
					},
				});
				const doneLine = JSON.stringify({ type: 'done' });
				res.write(`${rootLine}\n`);
				void waitForGate().then(async () => {
					if (!res.writableEnded && !res.destroyed) {
						res.write(`${sectionLine}\n${escalateLine}\n`);
					}
					await waitForGate();
					if (!res.writableEnded && !res.destroyed) {
						res.end(`${doneLine}\n`);
					}
				});
				return;
			}

			if (prompt.includes('gated close drawer')) {
				const latePayload = `${JSON.stringify({
					type: 'section',
					section: {
						kind: 'keyValueList',
						title: 'Late metadata',
						items: [{ label: 'Status', value: 'Late arrival', monospace: false }],
					},
				})}\n${JSON.stringify({ type: 'done' })}\n`;
				const settlement = bindGatedCloseSettlement(res, waitForGate(), latePayload);
				pendingGatedCloseSettlers.add(settlement.settleClosed);
				void settlement.promise.finally(() => {
					pendingGatedCloseSettlers.delete(settlement.settleClosed);
				});
				gatedCloseSettlementPromise = settlement.promise;
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.setHeader('cache-control', 'no-store');
				res.flushHeaders();
				res.write(
					`${JSON.stringify({
						type: 'root',
						mode: 'detail-drawer',
						title: 'Dismissible live drawer',
						subtitle: 'Close me mid-stream.',
						size: 'sm',
					})}\n`,
				);
				return;
			}

			if (prompt.includes('gated show')) {
				// Holds a read-only `show` stream open after its root frame (no sections yet), so a
				// browser proof can observe the in-bar streaming shelf and Cancel before any result.
				res.statusCode = 200;
				res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
				res.setHeader('cache-control', 'no-store');
				res.flushHeaders();
				res.write(
					`${JSON.stringify({
						type: 'root',
						mode: 'show',
						title: 'Held show stream',
						subtitle: null,
						size: null,
					})}\n`,
				);
				void waitForGate().then(() => {
					if (!res.writableEnded && !res.destroyed) {
						res.end(
							`${JSON.stringify({
								type: 'section',
								section: {
									kind: 'statusNotice',
									tone: 'info',
									title: 'Released show section',
									detail: 'Written only after the hold is released.',
								},
							})}\n${JSON.stringify({ type: 'done' })}\n`,
						);
					}
				});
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
							payload: { proposalKind: 'removePasskey', passkeyId: MOCK_PRIMARY_PASSKEY_ID },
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
								{ label: 'Passkey ID', value: MOCK_PRIMARY_PASSKEY_ID, monospace: true },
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
							payload: { proposalKind: 'removePasskey', passkeyId: MOCK_PRIMARY_PASSKEY_ID },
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
							{
								targetKind: 'approval',
								targetTitle: 'Pending approvals',
								targetSubtitle: null,
								actionLabel: 'Inspect',
								destructive: false,
								refinedPrompt: 'Show pending approvals',
							},
							{
								targetKind: 'workspace',
								targetTitle: 'staging workspace',
								targetSubtitle: null,
								actionLabel: 'Draft',
								destructive: false,
								refinedPrompt: 'Create workspace staging',
							},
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
		releaseNextGate,
		waitForGatedCloseSettlement: (signal?: AbortSignal): Promise<GatedCloseOutcome> => {
			if (signal === undefined) return gatedCloseSettlementPromise;
			if (signal.aborted) {
				return Promise.reject(
					signal.reason instanceof Error
						? signal.reason
						: new Error('Gated close settlement wait aborted'),
				);
			}
			return new Promise<GatedCloseOutcome>((resolve, reject) => {
				const onAbort = (): void => {
					reject(
						signal.reason instanceof Error
							? signal.reason
							: new Error('Gated close settlement wait aborted'),
					);
				};
				signal.addEventListener('abort', onAbort, { once: true });
				void gatedCloseSettlementPromise.then(
					(outcome) => {
						signal.removeEventListener('abort', onAbort);
						resolve(outcome);
					},
					(error: unknown) => {
						signal.removeEventListener('abort', onAbort);
						reject(error);
					},
				);
			});
		},
		close: (): Promise<void> =>
			new Promise<void>((resolve, reject) => {
				while (pendingGates.length > 0) {
					pendingGates.shift()?.();
				}
				for (const settleClosed of pendingGatedCloseSettlers) {
					settleClosed();
				}
				pendingGatedCloseSettlers.clear();
				for (const active of activeResponses) {
					active.destroy();
				}
				server.close((error) => {
					if (error !== undefined && error !== null) reject(error);
					else resolve();
				});
			}),
	};
}
