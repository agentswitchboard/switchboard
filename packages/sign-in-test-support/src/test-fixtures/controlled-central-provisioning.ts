import {
	authorizationRevisionPushSchema,
	centralProvisioningRequestSchema,
	centralStatementDigestRequestSchema,
	type AuthorizationRevisionPush,
} from '@agent-collaboration/sign-in-core';
import { decodeJwt, decodeProtectedHeader } from 'jose';

export type ControlledProvisioningReply =
	| 'unavailable'
	| 'provisioned'
	| 'lost-reply'
	/** D7: receive the send and never answer until `releaseHeld`, as an unresponsive central. */
	| 'hold'
	| 'organization-mismatch'
	| 'stale'
	| 'invalid-statement';
type ControlledCentralRoute =
	| '/internal/organization-provisioning'
	| '/internal/organization-statement-digest'
	| '/internal/organization-authorization-revisions'
	| '/internal/device-login-decisions'
	| '/internal/machine-token-decisions';
/** acknowledge: apply and ACK; lost-reply: apply, then lose the reply; the rest refuse. */
export type ControlledPushReply = 'acknowledge' | 'lost-reply' | 'unavailable' | 'conflict';
export interface CentralPeerArrival {
	readonly method: 'POST' | 'other';
	readonly path: ControlledCentralRoute | 'other';
	readonly hasAuthorization: boolean;
}
/** The facts central reports for its verified stored stamp; never the statement bytes. */
export interface ControlledStoredStamp {
	readonly digest: string;
	readonly expiresAt: number;
	readonly signingKeyId: string;
}
export interface ControlledProvisioningSend {
	readonly organizationId: string;
	readonly organizationStatement: string;
}
/** Exact accepted protocol bodies, retained privately by the organization journey. No headers. */
export interface CentralPeerExchange {
	readonly path: ControlledCentralRoute;
	readonly requestBody: string;
	readonly response:
		| { readonly kind: 'answered'; readonly status: number; readonly body: string }
		| { readonly kind: 'lost-reply' };
}
export interface ControlledCentralStateSnapshot {
	readonly kind: 'controlled-central-state-snapshot';
}
interface ControlledCentralPeerState {
	readonly sends: readonly ControlledProvisioningSend[];
	readonly exchanges: readonly CentralPeerExchange[];
	readonly digestReads: readonly string[];
	readonly arrivals: readonly CentralPeerArrival[];
	readonly pushes: readonly AuthorizationRevisionPush[];
	readonly heldCount: number;
	readonly stamps: readonly (readonly [string, ControlledStoredStamp])[];
	readonly floors: readonly (readonly [string, number])[];
	readonly reply: ControlledProvisioningReply;
	readonly pushReply: ControlledPushReply;
	readonly applySetup: boolean;
	readonly refuseUnstamped: boolean;
}
const centralStateSnapshots = new WeakMap<
	ControlledCentralStateSnapshot,
	ControlledCentralPeerState
>();

export interface ControlledCentralProvisioning {
	readonly exchanges: readonly CentralPeerExchange[];
	readonly arrivals: readonly CentralPeerArrival[];
	/** Every parsed revision push, in arrival order, whatever the reply was. */
	readonly pushes: readonly AuthorizationRevisionPush[];
	readonly replyToPushesWith: (mode: ControlledPushReply) => void;
	/** Simulates a recipient that lost its floors (r3 section 5): the next person push gets 412. */
	readonly forgetFloors: () => void;
	/** Resolves once the peer has received at least this many pushes in total. */
	readonly waitForPushes: (count: number) => Promise<void>;
	readonly sends: readonly ControlledProvisioningSend[];
	readonly digestReads: readonly string[];
	readonly replyWith: (mode: ControlledProvisioningReply) => void;
	/** Resolves once this many provisioning sends have been held in total. */
	readonly waitForHeld: (count: number) => Promise<void>;
	/** Ends every held send with a 503, so no request is left open at teardown. */
	readonly releaseHeld: () => void;
	/**
	 * On by default, as central's Initialize behaves: a `provisioned` setup statement (no
	 * `replaces`) for an organization the peer holds nothing for becomes its stored stamp. Without
	 * it, a ready organization would look forgotten to WS7's recovery.
	 */
	readonly applySetupStatements: (enabled: boolean) => void;
	readonly holdStamp: (organizationId: string, stamp: ControlledStoredStamp | null) => void;
	/**
	 * WS7: off by default. When on, an organization the peer holds no stamp for gets a bare 503 on
	 * every revision push, as pinned central `e847a888` answers an unstamped store
	 * (`organization_unstamped_routes.rs:244-301`).
	 */
	readonly refuseUnstampedStores: (enabled: boolean) => void;
	/** True once central holds both the organization floor and the person's floor. */
	readonly hasFloors: (organizationId: string, personId: string) => boolean;
	/** Capture an opaque immutable snapshot of stamps, floors and reply configuration. */
	readonly snapshotPeerState: () => ControlledCentralStateSnapshot;
	/** Restore stamps, floors and reply configuration from a prior snapshot. */
	readonly restorePeerState: (snapshot: ControlledCentralStateSnapshot) => void;
	/** Clear retained stamps and monotonic floors while keeping configured reply modes intact. */
	readonly resetPeerState: () => void;
	readonly fetch: (request: Request) => Promise<Response>;
}

const statusForRefusal = {
	'organization-mismatch': 403,
	stale: 409,
	'invalid-statement': 422,
} as const;

/** A producer-contract peer only. It proves consumer sends and parsing, never central's
 * stamp verification, CAS, record or isolation. */
export function createControlledCentralProvisioning(
	machineDecisions?: (request: Request) => Promise<Response>,
): ControlledCentralProvisioning {
	const sends: ControlledProvisioningSend[] = [];
	const exchanges: CentralPeerExchange[] = [];
	const digestReads: string[] = [];
	const arrivals: CentralPeerArrival[] = [];
	const stamps = new Map<string, ControlledStoredStamp>();
	let reply: ControlledProvisioningReply = 'unavailable';
	const pushes: AuthorizationRevisionPush[] = [];
	const floors = new Map<string, number>();
	let pushReply: ControlledPushReply = 'acknowledge';
	const pushWaiters: { readonly count: number; readonly resolve: () => void }[] = [];
	let heldCount = 0;
	let applySetup = true;
	let refuseUnstamped = false;
	const heldWaiters: { readonly count: number; readonly resolve: () => void }[] = [];
	const heldReleases: (() => void)[] = [];
	function floorKey(push: AuthorizationRevisionPush): string {
		return push.kind === 'organization'
			? `organization/${push.organizationId}`
			: `person/${push.organizationId}/${push.personId}`;
	}
	function applyFloor(push: AuthorizationRevisionPush): number {
		const retained = Math.max(floors.get(floorKey(push)) ?? 0, push.revision);
		floors.set(floorKey(push), retained);
		return retained;
	}
	function recordPush(push: AuthorizationRevisionPush): void {
		pushes.push(push);
		for (const waiter of pushWaiters.filter((entry) => pushes.length >= entry.count)) {
			pushWaiters.splice(pushWaiters.indexOf(waiter), 1);
			waiter.resolve();
		}
	}
	return {
		sends,
		exchanges,
		digestReads,
		arrivals,
		pushes,
		replyToPushesWith: (mode: ControlledPushReply): void => {
			pushReply = mode;
		},
		forgetFloors: (): void => {
			floors.clear();
		},
		waitForPushes: async (count: number): Promise<void> => {
			if (pushes.length >= count) return;
			const waiting = Promise.withResolvers<void>();
			pushWaiters.push({ count, resolve: waiting.resolve });
			return waiting.promise;
		},
		replyWith: (mode: ControlledProvisioningReply): void => {
			reply = mode;
		},
		waitForHeld: async (count: number): Promise<void> => {
			if (heldCount >= count) return;
			const waiting = Promise.withResolvers<void>();
			heldWaiters.push({ count, resolve: waiting.resolve });
			return waiting.promise;
		},
		applySetupStatements: (enabled: boolean): void => {
			applySetup = enabled;
		},
		releaseHeld: (): void => {
			for (const release of heldReleases.splice(0)) release();
		},
		refuseUnstampedStores: (enabled: boolean): void => {
			refuseUnstamped = enabled;
		},
		holdStamp: (organizationId: string, stamp: ControlledStoredStamp | null): void => {
			if (stamp === null) stamps.delete(organizationId);
			else stamps.set(organizationId, stamp);
		},
		hasFloors: (organizationId: string, personId: string): boolean =>
			floors.has(`organization/${organizationId}`) &&
			floors.has(`person/${organizationId}/${personId}`),
		snapshotPeerState: (): ControlledCentralStateSnapshot => {
			const token: ControlledCentralStateSnapshot = Object.freeze({
				kind: 'controlled-central-state-snapshot',
			});
			centralStateSnapshots.set(token, {
				sends: sends.map((entry) => ({ ...entry })),
				exchanges: exchanges.map((entry) => ({
					...entry,
					response: { ...entry.response },
				})),
				digestReads: [...digestReads],
				arrivals: arrivals.map((entry) => ({ ...entry })),
				pushes: pushes.map((entry) => ({ ...entry })),
				heldCount,
				stamps: [...stamps.entries()].map(
					([organizationId, stamp]) => [organizationId, { ...stamp }] as const,
				),
				floors: [...floors.entries()].map(([key, revision]) => [key, revision] as const),
				reply,
				pushReply,
				applySetup,
				refuseUnstamped,
			});
			return token;
		},
		restorePeerState: (snapshot: ControlledCentralStateSnapshot): void => {
			const state = centralStateSnapshots.get(snapshot);
			if (state === undefined) throw new Error('Unknown controlled central state snapshot');
			for (const release of heldReleases.splice(0)) release();
			pushWaiters.length = 0;
			heldWaiters.length = 0;
			sends.splice(0, sends.length, ...state.sends.map((entry) => ({ ...entry })));
			exchanges.splice(
				0,
				exchanges.length,
				...state.exchanges.map((entry) => ({ ...entry, response: { ...entry.response } })),
			);
			digestReads.splice(0, digestReads.length, ...state.digestReads);
			arrivals.splice(0, arrivals.length, ...state.arrivals.map((entry) => ({ ...entry })));
			pushes.splice(0, pushes.length, ...state.pushes.map((entry) => ({ ...entry })));
			heldCount = state.heldCount;
			stamps.clear();
			for (const [organizationId, stamp] of state.stamps) stamps.set(organizationId, { ...stamp });
			floors.clear();
			for (const [key, revision] of state.floors) floors.set(key, revision);
			reply = state.reply;
			pushReply = state.pushReply;
			applySetup = state.applySetup;
			refuseUnstamped = state.refuseUnstamped;
		},
		resetPeerState: (): void => {
			stamps.clear();
			floors.clear();
		},
		async fetch(request: Request): Promise<Response> {
			// Count before dispatch, body parsing or authorization rejection. Unknown paths
			// and methods are classified rather than retaining arbitrary request values.
			const pathname = new URL(request.url).pathname;
			const route =
				pathname === '/internal/organization-provisioning' ||
				pathname === '/internal/organization-statement-digest' ||
				pathname === '/internal/organization-authorization-revisions' ||
				pathname === '/internal/device-login-decisions' ||
				pathname === '/internal/machine-token-decisions'
					? pathname
					: 'other';
			arrivals.push({
				method: request.method === 'POST' ? 'POST' : 'other',
				path: route,
				hasAuthorization: request.headers.has('authorization'),
			});
			if (request.method !== 'POST' || route === 'other')
				return new Response(null, { status: 404 });
			if (
				route === '/internal/device-login-decisions' ||
				route === '/internal/machine-token-decisions'
			)
				return machineDecisions === undefined
					? new Response(null, { status: 404 })
					: await machineDecisions(request);
			if (request.headers.has('authorization')) return new Response(null, { status: 400 });
			const acceptedRoute: ControlledCentralRoute = route;
			const requestBody = await request.text();
			let body: unknown;
			try {
				body = JSON.parse(requestBody);
			} catch {
				body = null;
			}
			async function recordResponse(response: Response): Promise<Response> {
				exchanges.push({
					path: acceptedRoute,
					requestBody,
					response: {
						kind: 'answered',
						status: response.status,
						body: await response.clone().text(),
					},
				});
				return response;
			}
			if (route === '/internal/organization-authorization-revisions') {
				const parsed = authorizationRevisionPushSchema.safeParse(body);
				if (!parsed.success) return new Response(null, { status: 400 });
				recordPush(parsed.data);
				if (pushReply === 'unavailable') return recordResponse(new Response(null, { status: 503 }));
				if (refuseUnstamped && !stamps.has(parsed.data.organizationId))
					return recordResponse(new Response(null, { status: 503 }));
				if (pushReply === 'conflict') return recordResponse(new Response(null, { status: 409 }));
				// Central refuses a person floor whose organization floor it does not hold.
				if (
					parsed.data.kind === 'person' &&
					!floors.has(`organization/${parsed.data.organizationId}`)
				)
					return recordResponse(new Response(null, { status: 412 }));
				const acknowledgedRevision = applyFloor(parsed.data);
				if (pushReply === 'lost-reply') {
					exchanges.push({ path: route, requestBody, response: { kind: 'lost-reply' } });
					throw new Error('Controlled ACK lost after the floor applied');
				}
				return recordResponse(Response.json({ acknowledgedRevision }));
			}
			if (route === '/internal/organization-statement-digest') {
				const parsed = centralStatementDigestRequestSchema.safeParse(body);
				if (!parsed.success) return new Response(null, { status: 400 });
				digestReads.push(parsed.data.organizationId);
				const stamp = stamps.get(parsed.data.organizationId);
				return recordResponse(
					stamp === undefined ? new Response(null, { status: 404 }) : Response.json(stamp),
				);
			}
			const parsed = centralProvisioningRequestSchema.safeParse(body);
			if (!parsed.success) return new Response(null, { status: 400 });
			sends.push(parsed.data);
			switch (reply) {
				case 'lost-reply':
					exchanges.push({ path: route, requestBody, response: { kind: 'lost-reply' } });
					throw new Error('Controlled reply lost after peer receipt');
				case 'hold': {
					const released = Promise.withResolvers<void>();
					heldReleases.push(released.resolve);
					heldCount += 1;
					for (const waiter of heldWaiters.filter((entry) => heldCount >= entry.count)) {
						heldWaiters.splice(heldWaiters.indexOf(waiter), 1);
						waiter.resolve();
					}
					await released.promise;
					return new Response(null, { status: 503 });
				}
				case 'provisioned':
					if (applySetup && !stamps.has(parsed.data.organizationId)) {
						const statement = parsed.data.organizationStatement;
						const claims = decodeJwt(statement);
						const header = decodeProtectedHeader(statement);
						if (claims['replaces'] === undefined && typeof claims.exp === 'number')
							stamps.set(parsed.data.organizationId, {
								digest: Array.from(
									new Uint8Array(
										await globalThis.crypto.subtle.digest(
											'SHA-256',
											new TextEncoder().encode(statement),
										),
									),
									(byte) => byte.toString(16).padStart(2, '0'),
								).join(''),
								expiresAt: claims.exp,
								signingKeyId: String(header.kid),
							});
					}
					return recordResponse(Response.json({ result: 'provisioned' }));
				case 'unavailable':
					return recordResponse(new Response(null, { status: 503 }));
				case 'organization-mismatch':
				case 'stale':
				case 'invalid-statement':
					return recordResponse(new Response(null, { status: statusForRefusal[reply] }));
				default:
					return assertNeverReply(reply);
			}
		},
	};
}

function assertNeverReply(reply: never): never {
	throw new Error(`Unhandled controlled reply: ${String(reply)}`);
}
