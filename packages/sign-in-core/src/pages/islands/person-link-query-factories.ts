import {
	hashKey,
	QueryClient,
	mutationOptions,
	onlineManager,
	queryOptions,
	type FetchQueryOptions,
	type MutationOptions,
} from '@tanstack/react-query';

import type {
	LinkCallRefusal,
	PersonLinkCallAnswer,
	PersonLinkCallBody,
	PersonLinkCallName,
} from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	loadOrganizationAdminOverview,
	type OrganizationAdminCall,
	type OrganizationAdminCallOutcome,
	type OrganizationAdminLink,
	type OrganizationAdminOverview,
} from './organization-admin-calls';
import type { PersonLinkStore, PersonLinkSnapshot } from './person-link-store';

export type PersonLinkQueryError<TCallRefusal = never> =
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'signed-out' }
	| { readonly kind: 'not-confirmed' }
	| { readonly kind: 'link-refused'; readonly reason: LinkCallRefusal }
	| { readonly kind: 'call-refused'; readonly reason: TCallRefusal };

export class PersonLinkQueryFailure<TCallRefusal = never> extends Error {
	constructor(readonly detail: PersonLinkQueryError<TCallRefusal>) {
		super(detail.kind);
	}
}
type CallRefusal<Name extends PersonLinkCallName> = Extract<
	PersonLinkCallAnswer<Name>,
	{ result: 'refused' }
>['reason'];
type Scope = Pick<PersonLinkSnapshot, 'organizationId' | 'sessionGeneration'>;
// Share wire names across factories and invalidation to keep the browser bundle within budget.
const listMachineHarnessSnapshots = 'listMachineHarnessSnapshots';
const setMachineProfilePolicy = 'setMachineProfilePolicy';
const machineOnboarding = 'machineOnboarding';
const readWorkspaceHarnessUsage = 'readWorkspaceHarnessUsage';
const workspaceExtensions = 'workspaceExtensions';
const organizationTicketSigningKeys = 'organizationTicketSigningKeys';
const listOrganizationMachines = 'listOrganizationMachines';
const listOrganizationWorkspaces = 'listOrganizationWorkspaces';
const readOrganizationChangeRecords = 'readOrganizationChangeRecords';
const lookupOrganizationWorkspace = 'lookupOrganizationWorkspace';
const listPersonApprovals = 'listPersonApprovals';
const readPersonApproval = 'readPersonApproval';
const personSessionApproval = 'personSessionApproval';
const listWorkspaceThreads = 'listWorkspaceThreads';
const fetchPersonInbox = 'fetchPersonInbox';
const listThreadPosts = 'listThreadPosts';
const workspaceJoinRequest = 'workspaceJoinRequest';
const workspaceMembership = 'workspaceMembership';
const setMachineWorkspaceAllowance = 'setMachineWorkspaceAllowance';
const createOrganizationWorkspace = 'createOrganizationWorkspace';
const revokeOrganizationMachineEnrollment = 'revokeOrganizationMachineEnrollment';
const decidePersonApproval = 'decidePersonApproval';
const postToThread = 'postToThread';
const sendPersonDirectNudge = 'sendPersonDirectNudge';

const centralReadOptions = { staleTime: 15_000, gcTime: 300_000 } as const;
const options = {
	retry: false,
	networkMode: 'always',
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
} as const;

export function createSignedInQueryClient(): QueryClient {
	return new QueryClient({ defaultOptions: { queries: options, mutations: options } });
}

export function semanticParams(params: object): object {
	return Object.fromEntries(
		Object.entries(params).filter(([name]) => name !== 'operationId' && name !== 'correlationId'),
	);
}

type CentralKey = readonly ['central', number, OrganizationId, PersonLinkCallName, object];
export function centralQueryKey(
	sessionGeneration: number,
	organizationId: OrganizationId,
	callName: PersonLinkCallName,
	params: object,
): CentralKey {
	return ['central', sessionGeneration, organizationId, callName, semanticParams(params)];
}
export function signInQueryKey(
	sessionGeneration: number,
	endpoint: string,
	params: object,
): readonly ['sign-in', number, string, object] {
	return ['sign-in', sessionGeneration, endpoint, semanticParams(params)];
}
export function signInQueryOptions<Data>(
	key: ReturnType<typeof signInQueryKey>,
	read: () => Promise<Data>,
): FetchQueryOptions<Data> {
	return queryOptions<Data>({ ...options, staleTime: 0, queryKey: key, queryFn: read });
}

type LoadedOverview = Extract<OrganizationAdminOverview, { kind: 'loaded' }>;
export function organizationAdminOverviewQueryOptions(
	input: Parameters<typeof loadOrganizationAdminOverview>[0] & { readonly store: PersonLinkStore },
): FetchQueryOptions<LoadedOverview, PersonLinkQueryFailure> {
	const scope = input.store.getSnapshot();
	return queryOptions<LoadedOverview, PersonLinkQueryFailure>({
		...options,
		...centralReadOptions,
		queryKey: centralQueryKey(
			scope.sessionGeneration,
			scope.organizationId,
			readOrganizationChangeRecords,
			{ overview: true },
		),
		queryFn: async () => {
			const result = await loadOrganizationAdminOverview({
				...input,
				onFailure: (detail) => {
					throw new PersonLinkQueryFailure(detail);
				},
			});
			if (result.kind !== 'loaded') throw new PersonLinkQueryFailure({ kind: 'unavailable' });
			return result;
		},
	});
}

type Answered<Name extends PersonLinkCallName> = Extract<
	OrganizationAdminCallOutcome<Name>,
	{ kind: 'answered' }
>;
type ReadFactory<Name extends PersonLinkCallName> = (
	scope: Scope,
	params: PersonLinkCallBody<Name>,
	read: () => Promise<Answered<Name>>,
) => FetchQueryOptions<Answered<Name>, PersonLinkQueryFailure<CallRefusal<Name>>>;
function readFactory<Name extends PersonLinkCallName>(call: Name): ReadFactory<Name> {
	return (scope, params, read) =>
		queryOptions<Answered<Name>, PersonLinkQueryFailure<CallRefusal<Name>>>({
			...options,
			...centralReadOptions,
			...(call === organizationTicketSigningKeys ? { staleTime: 0 } : {}),
			queryKey: centralQueryKey(scope.sessionGeneration, scope.organizationId, call, params),
			queryFn: read,
		});
}
export const organizationMachinesQueryOptions = readFactory(listOrganizationMachines);
export const boardsDirectoryQueryOptions = readFactory(listOrganizationWorkspaces);
export const approvalsInboxQueryOptions = readFactory(listPersonApprovals);
export const focusedApprovalQueryOptions = readFactory(readPersonApproval);
export const sessionApprovalsQueryOptions = readFactory(personSessionApproval);
export const boardsThreadsQueryOptions = readFactory(listWorkspaceThreads);
export const boardsInboxQueryOptions = readFactory(fetchPersonInbox);
export const threadPostsQueryOptions = readFactory(listThreadPosts);

type WriteFactory<Name extends PersonLinkCallName> = (
	scope: Scope,
	write: () => Promise<Answered<Name>>,
) => MutationOptions<Answered<Name>, PersonLinkQueryFailure<CallRefusal<Name>>>;
function writeFactory<Name extends PersonLinkCallName>(call: Name): WriteFactory<Name> {
	return (scope, write) => {
		const startedOnline = onlineManager.isOnline();
		return mutationOptions<Answered<Name>, PersonLinkQueryFailure<CallRefusal<Name>>>({
			...options,
			mutationKey: centralQueryKey(scope.sessionGeneration, scope.organizationId, call, {}),
			mutationFn: async () => {
				if (!startedOnline || !onlineManager.isOnline())
					throw new PersonLinkQueryFailure({ kind: 'unavailable' });
				return write();
			},
		});
	};
}
export const setMachineWorkspaceAllowanceMutationOptions = writeFactory(
	setMachineWorkspaceAllowance,
);
export const createWorkspaceMutationOptions = writeFactory(createOrganizationWorkspace);
export const revokeMachineEnrollmentMutationOptions = writeFactory(
	revokeOrganizationMachineEnrollment,
);
export const decideApprovalMutationOptions = writeFactory(decidePersonApproval);
export const decideSessionApprovalMutationOptions = writeFactory(personSessionApproval);
export const composeSendMutationOptions = writeFactory(postToThread);

const reads: { [Name in PersonLinkCallName]?: ReadFactory<Name> } = {
	[listMachineHarnessSnapshots]: readFactory(listMachineHarnessSnapshots),
	[machineOnboarding]: readFactory(machineOnboarding),
	[readWorkspaceHarnessUsage]: readFactory(readWorkspaceHarnessUsage),
	[workspaceExtensions]: readFactory(workspaceExtensions),
	[organizationTicketSigningKeys]: readFactory(organizationTicketSigningKeys),
	[listOrganizationMachines]: organizationMachinesQueryOptions,
	[listOrganizationWorkspaces]: boardsDirectoryQueryOptions,
	[readOrganizationChangeRecords]: readFactory(readOrganizationChangeRecords),
	[lookupOrganizationWorkspace]: readFactory(lookupOrganizationWorkspace),
	[listPersonApprovals]: approvalsInboxQueryOptions,
	[readPersonApproval]: focusedApprovalQueryOptions,
	[personSessionApproval]: sessionApprovalsQueryOptions,
	[listWorkspaceThreads]: boardsThreadsQueryOptions,
	[fetchPersonInbox]: boardsInboxQueryOptions,
	[listThreadPosts]: threadPostsQueryOptions,
	[workspaceJoinRequest]: readFactory(workspaceJoinRequest),
	[workspaceMembership]: readFactory(workspaceMembership),
};
const writes: { [Name in PersonLinkCallName]?: WriteFactory<Name> } = {
	[setMachineProfilePolicy]: writeFactory(setMachineProfilePolicy),
	[machineOnboarding]: writeFactory(machineOnboarding),
	[workspaceExtensions]: writeFactory(workspaceExtensions),
	[organizationTicketSigningKeys]: writeFactory(organizationTicketSigningKeys),
	[setMachineWorkspaceAllowance]: setMachineWorkspaceAllowanceMutationOptions,
	[createOrganizationWorkspace]: createWorkspaceMutationOptions,
	[revokeOrganizationMachineEnrollment]: revokeMachineEnrollmentMutationOptions,
	[decidePersonApproval]: decideApprovalMutationOptions,
	[personSessionApproval]: decideSessionApprovalMutationOptions,
	[postToThread]: composeSendMutationOptions,
	[sendPersonDirectNudge]: writeFactory(sendPersonDirectNudge),
	[workspaceJoinRequest]: writeFactory(workspaceJoinRequest),
	[workspaceMembership]: writeFactory(workspaceMembership),
};

function invalidationTargetsForMutation(
	call: PersonLinkCallName,
): 'organization-namespace' | readonly PersonLinkCallName[] {
	switch (call) {
		case setMachineProfilePolicy:
		case machineOnboarding:
			return [listMachineHarnessSnapshots, readWorkspaceHarnessUsage];
		case workspaceExtensions:
			return [workspaceExtensions];
		case organizationTicketSigningKeys:
			return [organizationTicketSigningKeys, readOrganizationChangeRecords];
		case postToThread:
			return [listThreadPosts, listWorkspaceThreads, fetchPersonInbox];
		case sendPersonDirectNudge:
			return [fetchPersonInbox];
		case decidePersonApproval:
			return [listPersonApprovals, readPersonApproval];
		case personSessionApproval:
			return [personSessionApproval];
		case setMachineWorkspaceAllowance:
		case createOrganizationWorkspace:
		case revokeOrganizationMachineEnrollment:
		case workspaceMembership:
		case workspaceJoinRequest:
			return 'organization-namespace';
		case readWorkspaceHarnessUsage:
		case listMachineHarnessSnapshots:
		case listOrganizationMachines:
		case fetchPersonInbox:
		case listOrganizationWorkspaces:
		case listPersonApprovals:
		case listThreadPosts:
		case listWorkspaceThreads:
		case lookupOrganizationWorkspace:
		case readOrganizationChangeRecords:
		case readPersonApproval:
			return [];
		default:
			return call satisfies never;
	}
}

interface QueryLinkOptions extends Pick<
	PersonLinkStore,
	'queryClient' | 'isActive' | 'retainOperationId' | 'clearRetainedOperationId'
> {
	readonly transport: OrganizationAdminLink;
	readonly scope: Scope;
	readonly restoreOperationId?: (
		request: OrganizationAdminCall<PersonLinkCallName>,
	) => Promise<string | undefined>;
	readonly onStepUpRequired?: (request: OrganizationAdminCall<PersonLinkCallName>) => void;
	readonly onOperationSettled?: (request: OrganizationAdminCall<PersonLinkCallName>) => void;
}

export function retainedWriteKey(
	request: OrganizationAdminCall<PersonLinkCallName>,
): string | undefined {
	const { call, body } = request;
	switch (call) {
		case organizationTicketSigningKeys:
			return 'operationId' in body && 'operation' in body
				? JSON.stringify([call, body.operation, 'kid' in body ? body.kid : null])
				: undefined;
		case setMachineProfilePolicy:
			return 'profileId' in body && 'machineId' in body && 'harness' in body
				? JSON.stringify([call, body.machineId, body.harness, body.profileId])
				: undefined;
		case machineOnboarding:
			return 'operation' in body
				? JSON.stringify([
						call,
						body.operation,
						'machineId' in body ? body.machineId : null,
						'harness' in body ? body.harness : null,
						'ceremonyId' in body ? body.ceremonyId : null,
					])
				: undefined;
		case workspaceExtensions:
			return 'operation' in body && 'workspaceId' in body
				? JSON.stringify([
						call,
						body.operation,
						body.workspaceId,
						'machineId' in body ? body.machineId : null,
						'harness' in body ? body.harness : null,
					])
				: undefined;
		case decidePersonApproval:
			return 'requestId' in body ? call + body.requestId : undefined;
		case personSessionApproval:
			return 'approvalId' in body ? call + body.approvalId : undefined;
		case workspaceMembership:
		case workspaceJoinRequest:
			return 'operation' in body
				? JSON.stringify([
						call,
						body.operation,
						'workspaceId' in body ? body.workspaceId : null,
						'targetPersonId' in body ? body.targetPersonId : null,
						'joinRequestId' in body ? body.joinRequestId : null,
					])
				: undefined;
		case setMachineWorkspaceAllowance:
			return 'machineId' in body && 'workspaceId' in body
				? JSON.stringify([call, body.machineId, body.workspaceId])
				: undefined;
		case revokeOrganizationMachineEnrollment:
			return 'enrollmentId' in body ? call + ':' + body.enrollmentId : undefined;
		case readWorkspaceHarnessUsage:
		case listMachineHarnessSnapshots:
		case listOrganizationMachines:
		case createOrganizationWorkspace:
		case postToThread:
		case sendPersonDirectNudge:
		case fetchPersonInbox:
		case listOrganizationWorkspaces:
		case listPersonApprovals:
		case listThreadPosts:
		case listWorkspaceThreads:
		case lookupOrganizationWorkspace:
		case readOrganizationChangeRecords:
		case readPersonApproval:
			return undefined;
		default:
			return call satisfies never;
	}
}

class RefusedAnswer<Name extends PersonLinkCallName> extends PersonLinkQueryFailure<unknown> {
	constructor(
		readonly call: Name,
		readonly outcome: Answered<Name>,
		reason: unknown,
	) {
		super({ kind: 'call-refused', reason });
	}
}

export function matchesCall<Name extends PersonLinkCallName>(
	error: unknown,
	call: Name,
): error is RefusedAnswer<Name> {
	return error instanceof RefusedAnswer && error.call === call;
}

const protectedFields = new Set([
	'machineId',
	'ceremonyId',
	'workspaceId',
	'threadId',
	'requestId',
	'approvalId',
	'filter',
	'operation',
]);
function protectedResource({ call, body }: OrganizationAdminCall<PersonLinkCallName>): object {
	// The bundle and projections share one workspace query. A cancel or submission protects the same ceremony as its status read.
	if (call === workspaceExtensions && 'workspaceId' in body)
		return { workspaceId: body.workspaceId };
	if (call === machineOnboarding && 'ceremonyId' in body) return { ceremonyId: body.ceremonyId };
	return Object.fromEntries(
		Object.entries(body).filter(([field, value]) => value !== null && protectedFields.has(field)),
	);
}
function rejectsAuthority(reason: string): boolean {
	return reason === 'authorityLapsed' || reason === 'sessionProofNotAccepted';
}
export function evictProtectedReads(
	client: QueryClient,
	scope: Scope,
	request: OrganizationAdminCall<PersonLinkCallName>,
	reason: string,
): void {
	const namespace = ['central', scope.sessionGeneration, scope.organizationId];
	const all = rejectsAuthority(reason);
	if (!all && reason !== 'notPermitted' && reason !== 'secondFactorRequired') return;
	const { call } = request;
	const key = all ? namespace : [...namespace, call, protectedResource(request)];
	const cache = client.getQueryCache();
	for (const query of cache.findAll({ queryKey: key })) {
		// Removing the live fetch cancels its retryer and replaces the typed refusal
		// with CancelledError for every joined reader. Erase data before notifying
		// observers, then retire the entry when its rejection has been delivered.
		if (query.state.fetchStatus === 'fetching' && query.queryKey[3] === call) {
			query.setState({ data: undefined, dataUpdatedAt: 0 });
			const unsubscribe = cache.subscribe((event) => {
				if (event.query !== query) return;
				if (event.type === 'removed') {
					unsubscribe();
					return;
				}
				if (event.type !== 'updated' || event.query.state.fetchStatus !== 'idle') return;
				unsubscribe();
				if (query.state.status === 'error' && !query.getObserversCount()) cache.remove(query);
			});
		} else {
			query.setState({
				data: undefined,
				dataUpdatedAt: 0,
				status: 'error',
				error: new PersonLinkQueryFailure({ kind: 'unavailable' }),
			});
			cache.remove(query);
		}
	}
}

// Apply Query at the call boundary so pagination, visibility and the existing UI
// outcome mappings stay with the domain clients. Only successful replies enter the cache.
export function createQueryLink(
	input: QueryLinkOptions,
): OrganizationAdminLink & { readonly checked: OrganizationAdminLink } {
	const { transport, scope, queryClient } = input;
	// The transport drains replies in order. A page already queued at refusal
	// must not publish under the authority that was just lost.
	interface PendingRead {
		readonly call: PersonLinkCallName;
		readonly resource: string;
		revoked: boolean;
	}
	const pendingReads = new Set<PendingRead>();
	function refuse(request: OrganizationAdminCall<PersonLinkCallName>, reason: string): void {
		if (!rejectsAuthority(reason) && reason !== 'notPermitted' && reason !== 'secondFactorRequired')
			return;
		const resource = hashKey([protectedResource(request)]);
		for (const pending of pendingReads) {
			if (
				rejectsAuthority(reason) ||
				(pending.call === request.call && pending.resource === resource)
			)
				pending.revoked = true;
		}
		evictProtectedReads(queryClient, scope, request, reason);
	}

	async function execute<Name extends PersonLinkCallName>(
		cached: boolean,
		request: OrganizationAdminCall<Name>,
		send: (call: OrganizationAdminCall<Name>) => Promise<OrganizationAdminCallOutcome<Name>>,
	): Promise<OrganizationAdminCallOutcome<Name>> {
		if (!input.isActive()) return { kind: 'signed-out' };
		const { call, body } = request;
		const mutation = 'operationId' in body ? writes[call] : undefined;
		const startedOnline = onlineManager.isOnline();
		const key = mutation ? retainedWriteKey(request) : undefined;
		let id =
			key !== undefined && 'operationId' in body
				? input.retainOperationId(key, hashKey([semanticParams(body)]), body.operationId)
				: undefined;
		// Capture the write before the first await. The editor may change while
		// a confirmation is pending, but that must never alter a retry under the same ID.
		let outgoing = mutation
			? structuredClone(id === undefined ? request : { call, body: { ...body, operationId: id } })
			: request;
		if (mutation && input.restoreOperationId !== undefined) {
			const restored = await input.restoreOperationId(outgoing);
			if (restored !== undefined) {
				id = restored;
				outgoing = { call, body: { ...outgoing.body, operationId: restored } };
			}
		}

		async function run(): Promise<Answered<Name>> {
			if (mutation && !startedOnline) throw new PersonLinkQueryFailure({ kind: 'unavailable' });
			const pending: PendingRead = {
				call,
				resource: hashKey([protectedResource(request)]),
				revoked: false,
			};
			if (!mutation) pendingReads.add(pending);
			let outcome: OrganizationAdminCallOutcome<Name>;
			try {
				outcome = await send(outgoing);
			} finally {
				pendingReads.delete(pending);
			}
			if (pending.revoked) throw new PersonLinkQueryFailure({ kind: 'unavailable' });
			if (!input.isActive()) throw new PersonLinkQueryFailure({ kind: 'signed-out' });
			if (outcome.kind === 'signed-out') queryClient.clear();
			if (outcome.kind === 'link-refused') refuse(request, outcome.reason.kind);
			const needsStepUp =
				outcome.kind === 'answered' &&
				'result' in outcome.answer &&
				outcome.answer.result === 'refused' &&
				outcome.answer.reason.kind === 'secondFactorRequired';
			const needsFreshPasskey =
				outcome.kind === 'answered' &&
				'result' in outcome.answer &&
				outcome.answer.result === 'refused' &&
				outcome.answer.reason.kind === 'freshPasskeyRequired';
			const keepRetainedOperationId =
				needsFreshPasskey ||
				outcome.kind === 'unavailable' ||
				outcome.kind === 'not-confirmed' ||
				(outcome.kind === 'link-refused' && outcome.reason.kind === 'centralFault') ||
				needsStepUp;
			if (needsStepUp) input.onStepUpRequired?.(outgoing);
			if (mutation && !keepRetainedOperationId) input.onOperationSettled?.(outgoing);
			if (key !== undefined && !keepRetainedOperationId) input.clearRetainedOperationId(key, id);
			switch (outcome.kind) {
				case 'answered': {
					const answer = outcome.answer;
					if ('result' in answer && answer.result === 'refused') {
						refuse(request, answer.reason.kind);
						throw new RefusedAnswer(call, outcome, answer.reason);
					}
					return outcome;
				}
				case 'link-refused':
				case 'not-confirmed':
				case 'signed-out':
				case 'unavailable':
					throw new PersonLinkQueryFailure(outcome);
				default:
					return outcome satisfies never;
			}
		}
		try {
			if (mutation) {
				const result = !cached
					? await run()
					: await queryClient.getMutationCache().build(queryClient, mutation(scope, run)).execute();
				if (!input.isActive()) return { kind: 'signed-out' };
				// Leave outstanding readers to drain. The domain clients refresh their
				// affected lists after a write and retain terminal decisions over older pages.
				const namespace = ['central', scope.sessionGeneration, scope.organizationId] as const;
				const targets = invalidationTargetsForMutation(call);
				await queryClient.invalidateQueries({
					queryKey: namespace,
					predicate: (query) =>
						targets === 'organization-namespace' ||
						targets.some((target) => query.queryKey[3] === target),
					refetchType: 'none',
				});
				return result;
			}
			if (!cached) return await run();
			const read = reads[call];
			if (!read) throw new Error('Missing query for ' + call);
			return await queryClient.fetchQuery(read(scope, body, run));
		} catch (error) {
			if (!input.isActive()) return { kind: 'signed-out' };
			if (!cached) throw error;
			if (matchesCall(error, call)) return error.outcome;
			if (error instanceof PersonLinkQueryFailure) {
				const detail: PersonLinkQueryError<unknown> = error.detail;
				switch (detail.kind) {
					case 'link-refused':
					case 'signed-out':
					case 'not-confirmed':
					case 'unavailable':
						return detail;
					case 'call-refused':
						break;
					default:
						return detail satisfies never;
				}
			}
			return { kind: 'unavailable' };
		}
	}
	function adapter(cached: boolean): OrganizationAdminLink {
		return {
			...transport,
			call: (request, confirm, shouldContinue) =>
				execute(cached, request, (current) => transport.call(current, confirm, shouldContinue)),
			sendOnce: (request, shouldContinue, onGeneration) =>
				execute(cached, request, (current) =>
					transport.sendOnce(current, shouldContinue, onGeneration),
				),
		};
	}
	return { ...adapter(true), checked: adapter(false) };
}
