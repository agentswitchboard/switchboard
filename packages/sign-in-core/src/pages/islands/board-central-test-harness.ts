import { z } from 'zod';

import type {
	PersonLinkCallPorts,
	PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonLinkSocketEvent } from '#sign-in-core/person-link/person-link-calls';

const sentFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.record(z.string(), z.unknown()) }),
	}),
});
export type SentBoardFrame = z.infer<typeof sentFrameSchema>;

/**
 * Central's answer body to one call, or `close` for a link that drops before answering. A promise
 * of either holds the answer until it settles (an event barrier the test releases).
 */
export type BoardCentralScript = (frame: SentBoardFrame) => unknown;

/**
 * Central over scripted person links for the Board and nudge calls: every frame sent is parsed
 * strictly and recorded, and each answer is the script's, correlated as central correlates it.
 * IDs (correlation and operation) count up as UUIDv7s.
 */
export function scriptedBoardCentral(props: {
	readonly organizationId: string;
	readonly script: BoardCentralScript;
}): { readonly sent: SentBoardFrame[]; readonly ports: PersonLinkCallPorts } {
	const sent: SentBoardFrame[] = [];
	let nextIdCount = 0;
	return {
		sent,
		ports: {
			nextId: (): string => {
				nextIdCount += 1;
				return `019a3dce-6000-7000-8000-${nextIdCount.toString(16).padStart(12, '0')}`;
			},
			openPersonLink: async (): Promise<PersonLinkConnection> => {
				let open = true;
				const replies: PersonLinkSocketEvent[] = [];
				let waiting: ((event: PersonLinkSocketEvent) => void) | null = null;
				function deliver(event: PersonLinkSocketEvent): void {
					if (waiting === null) {
						replies.push(event);
						return;
					}
					const resolve = waiting;
					waiting = null;
					resolve(event);
				}
				return {
					kind: 'open',
					isOpen: () => open,
					close: (): void => {
						open = false;
					},
					socket: {
						send: (text: string): void => {
							const frame = sentFrameSchema.parse(JSON.parse(text));
							sent.push(frame);
							const reply = (answer: unknown): void => {
								if (answer === 'close') {
									open = false;
									deliver({ kind: 'closed', code: 1006 });
									return;
								}
								deliver({
									kind: 'text',
									text: JSON.stringify({
										kind: 'centralCallReply',
										correlationId: frame.correlationId,
										result: {
											kind: 'answered',
											reply: {
												call: frame.request.call,
												envelope: { target: props.organizationId, body: answer },
											},
										},
									}),
								});
							};
							const answer = props.script(frame);
							if (answer instanceof Promise) {
								void answer.then(reply);
								return;
							}
							reply(answer);
						},
						next: (): Promise<PersonLinkSocketEvent> => {
							const queued = replies.shift();
							if (queued !== undefined) return Promise.resolve(queued);
							return new Promise((resolve): void => {
								waiting = resolve;
							});
						},
					},
				};
			},
		},
	};
}
