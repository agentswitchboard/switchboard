/** @jsxImportSource react */
/** Browser entry for all Switchboard sign-in pages (Zero-SSR client SPA on switchboard-ui
 * and switchboard-auth-ui). Better Auth's endpoints still decide every effect. */
// First: no schema may be constructed before zod's JIT is switched off.
import '#sign-in-core/pages/islands/zod-without-jit';
import {
	DeviceApprovalFrame,
	type KnownWorkspaceSummary,
	type PasskeyListItem,
	type SignInErrorState,
} from '@agent-collaboration/switchboard-auth-ui';
import { CeremonyFrame, toast, ToastRegion } from '@agent-collaboration/switchboard-ui';
import { passkeyClient } from '@better-auth/passkey/client';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import * as React from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { z } from 'zod';

import type {
	OrganizationPeopleListRequest,
	OrganizationPersonLookupRequest,
} from '#sign-in-core/contracts/organization-membership';
import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
} from '#sign-in-core/pages/islands/browser-person-link';
import { DeviceApproval } from '#sign-in-core/pages/islands/device-approval';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	buildCleanedCreateWorkspaceUrl,
	OrganizationAdmin,
	readCreateWorkspaceDraftFromSearch,
	type CreateWorkspaceDraftInput,
} from '#sign-in-core/pages/islands/organization-admin';
import type {
	OrganizationAdminPorts,
	PersonLinkCallPorts,
	SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	OrganizationPeople,
	type OrganizationPeopleTransport,
} from '#sign-in-core/pages/islands/organization-people';
import {
	peopleChangeOutcomeFromResponse,
	type PeopleChangeOutcome,
} from '#sign-in-core/pages/islands/organization-people-management';
import {
	AuthErrorRouteView,
	ConsentNoticeRouteView,
	DeviceSignInRouteView,
	FactorEnrollmentRouteView,
	FactorRefusalRouteView,
	OwnerReadyRouteView,
	RecoveryCodesRouteView,
	SignInRouteView,
} from '#sign-in-core/pages/islands/owner-ceremonies';
import { attachPasskeySignInTurnstile } from '#sign-in-core/pages/islands/passkey-sign-in-turnstile';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import {
	signInIslandAttribute,
	signInIslandStateSchema,
	type SignInIslandState,
	type SignInTurnstile,
} from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	LiveSwitchboardShell,
	SignedInNavigation,
	type PasskeyManagementPorts,
	type PasskeyMutationResult,
} from '#sign-in-core/pages/islands/signed-in-navigation';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';

const authClient = createAuthClient({
	plugins: [twoFactorClient(), passkeyClient()],
});

const secondFactorVerificationPaths = {
	app: '/api/auth/two-factor/verify-totp',
	recovery: '/api/auth/two-factor/verify-backup-code',
} as const satisfies Record<SecondFactorCode['factor'], string>;

async function verifySecondFactor(factor: SecondFactorCode): Promise<boolean> {
	try {
		const response = await fetch(secondFactorVerificationPaths[factor.factor], {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ code: factor.code }),
		});
		return response.ok;
	} catch {
		return false;
	}
}

async function postPeopleChange(path: string, body: unknown): Promise<PeopleChangeOutcome> {
	const response = await fetch(path, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	const answer: unknown = await response.json().catch((): null => null);
	return peopleChangeOutcomeFromResponse(response.status, answer);
}

const organizationPeopleTransport: OrganizationPeopleTransport = {
	list: async (request: OrganizationPeopleListRequest): Promise<unknown> => {
		let reply: unknown;
		await authClient.$fetch<unknown>('/organization/people-list', {
			method: 'GET',
			query: request,
			onResponse: async ({ response }): Promise<void> => {
				reply = await response.clone().json();
			},
		});
		return reply;
	},
	lookup: async (request: OrganizationPersonLookupRequest): Promise<unknown> => {
		let reply: unknown;
		await authClient.$fetch<unknown>('/organization/person-membership', {
			method: 'POST',
			body: request,
			onResponse: async ({ response }): Promise<void> => {
				reply = await response.clone().json();
			},
		});
		return reply;
	},
};

const ownerPeopleTransport: OrganizationPeopleTransport = {
	...organizationPeopleTransport,
	management: {
		invite: (request) => postPeopleChange('/api/auth/organization/invite-member', request),
		removeMember: (request) => postPeopleChange('/api/auth/organization/remove-member', request),
		verifySecondFactor,
		confirmPasskey: confirmBrowserPasskey,
	},
};

const personLinkCallPorts: PersonLinkCallPorts = {
	openPersonLink: (organizationId) =>
		openBrowserPersonLink({
			organizationId,
			ports: {
				fetch: (input, init) => fetch(input, init),
				WebSocket,
			},
		}),
	nextId: mintBrowserUuidV7,
};

const organizationAdminPorts: OrganizationAdminPorts = {
	...personLinkCallPorts,
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
	reload: (): void => location.reload(),
};

const linkedAccountsPorts: LinkedAccountsPorts = {
	fetch: (input, init) => fetch(input, init),
	assign: (url): void => location.assign(url),
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
};

const listedPasskeysSchema = z.array(
	z.object({
		id: z.string(),
		name: z.string().nullable().optional(),
		createdAt: z.union([z.string(), z.date()]).nullable().optional(),
	}),
);

function formatPasskeyDate(value: string | Date | null | undefined): string {
	if (value === null || value === undefined) return 'Added';
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return 'Added';
	return `Added ${date.toISOString().slice(0, 10)}`;
}

function passkeyResultFromError(error: { readonly status?: number } | null): PasskeyMutationResult {
	if (error === null) return true;
	return error.status === 403 ? 'step-up-required' : false;
}

const passkeyManagementPorts: PasskeyManagementPorts = {
	list: async (): Promise<readonly PasskeyListItem[]> => {
		const response = await fetch('/api/auth/passkey/list-user-passkeys', {
			method: 'GET',
			credentials: 'same-origin',
		});
		if (!response.ok) throw new Error('Passkeys unavailable.');
		const parsed = listedPasskeysSchema.parse(await response.json());
		return parsed.map((entry) => ({
			id: entry.id,
			name:
				entry.name !== null && entry.name !== undefined && entry.name.trim().length > 0
					? entry.name
					: 'Passkey',
			created: formatPasskeyDate(entry.createdAt),
			lastUsed: 'Passkey credential',
		}));
	},
	add: async (): Promise<PasskeyMutationResult> => {
		const result = await authClient.passkey.addPasskey({ name: 'My passkey' });
		return passkeyResultFromError(result.error);
	},
	rename: async (passkeyId: string, name: string): Promise<PasskeyMutationResult> => {
		const result = await authClient.$fetch('/passkey/update-passkey', {
			method: 'POST',
			body: { id: passkeyId, name },
		});
		return passkeyResultFromError(result.error);
	},
	remove: async (passkeyId: string): Promise<PasskeyMutationResult> => {
		const result = await authClient.$fetch('/passkey/remove', {
			method: 'POST',
			body: { id: passkeyId },
		});
		return passkeyResultFromError(result.error);
	},
};

async function runPasskeySignIn(
	continueLocation: string,
	turnstileMode: SignInTurnstile['kind'],
): Promise<SignInErrorState | null> {
	try {
		// The SDK applies per-call fetch options only to verification, after the options GET.
		const signInClient = createAuthClient({
			plugins: [twoFactorClient(), passkeyClient()],
			fetchOptions: {
				onRequest: (context) => attachPasskeySignInTurnstile(context, turnstileMode),
			},
		});
		const result = await signInClient.signIn.passkey({ autoFill: false });
		if (result.error !== null) {
			const message = result.error.message ?? 'Passkey sign-in did not complete.';
			toast.error(message);
			return {
				title: 'Passkey sign-in failed',
				detail: message,
			};
		}
		location.assign(continueLocation);
		return null;
	} catch (error: unknown) {
		const detail = error instanceof Error ? error.message : 'Passkey sign-in unavailable.';
		toast.error(detail);
		return {
			title: 'Passkey sign-in failed',
			detail,
		};
	}
}

function OrganizationAdminShellRoute(props: {
	readonly state: Extract<SignInIslandState, { readonly kind: 'organization-admin' }>;
}): ReactElement {
	const { state } = props;
	const [initialDraft] = React.useState<CreateWorkspaceDraftInput | null>(() =>
		typeof window === 'undefined'
			? null
			: readCreateWorkspaceDraftFromSearch(window.location.search),
	);
	const [createSheetOpen, setCreateSheetOpen] = React.useState(() => initialDraft !== null);
	const [workspaceName, setWorkspaceName] = React.useState(() => initialDraft?.name ?? '');
	const [workspaceDescription, setWorkspaceDescription] = React.useState(
		() => initialDraft?.description ?? '',
	);
	const [knownWorkspaces, setKnownWorkspaces] = React.useState<readonly KnownWorkspaceSummary[]>(
		[],
	);

	React.useEffect(() => {
		if (
			typeof window === 'undefined' ||
			readCreateWorkspaceDraftFromSearch(window.location.search) === null
		) {
			return;
		}
		window.history.replaceState(
			window.history.state,
			'',
			buildCleanedCreateWorkspaceUrl(window.location),
		);
	}, []);

	const handleCommitCreateWorkspace = React.useCallback(
		(input: { readonly name: string; readonly description: string }): void => {
			setWorkspaceName(input.name);
			setWorkspaceDescription(input.description);
			setCreateSheetOpen(true);
		},
		[],
	);

	const handleWorkspacesChanged = React.useCallback(
		(items: readonly OrganizationWorkspace[]): void => {
			setKnownWorkspaces(
				items.map((item) => ({
					id: item.workspaceId,
					name: item.name,
				})),
			);
		},
		[],
	);

	const admin = (
		<OrganizationAdmin
			organizationId={state.organizationId}
			organizationName={state.organizationName}
			operationId={state.operationId}
			showPeopleLink={state.showPeopleLink}
			ports={organizationAdminPorts}
			createDraft={{
				open: createSheetOpen,
				name: workspaceName,
				description: workspaceDescription,
				onOpenChange: setCreateSheetOpen,
				onNameChange: setWorkspaceName,
				onDescriptionChange: setWorkspaceDescription,
			}}
			onWorkspacesChanged={handleWorkspacesChanged}
		/>
	);
	return state.navigation === undefined ? (
		<CeremonyFrame wide>{admin}</CeremonyFrame>
	) : (
		<LiveSwitchboardShell
			navigation={state.navigation}
			knownWorkspaces={knownWorkspaces}
			onCommitCreateWorkspace={handleCommitCreateWorkspace}
		>
			{admin}
		</LiveSwitchboardShell>
	);
}

function SignInPageContent({ state }: { readonly state: SignInIslandState }): ReactElement {
	switch (state.kind) {
		case 'sign-in':
			return (
				<SignInRouteView
					state={state}
					onPasskeySignIn={(continueLocation) =>
						runPasskeySignIn(continueLocation, state.turnstile.kind)
					}
				/>
			);
		case 'owner-ready':
			return (
				<OwnerReadyRouteView
					state={state}
					onAddPasskey={async (): Promise<boolean> => (await passkeyManagementPorts.add()) === true}
					onConfirmPasskey={confirmBrowserPasskey}
					onVerifyAppCode={(code): Promise<boolean> => verifySecondFactor({ factor: 'app', code })}
					onVerifyRecoveryCode={(code): Promise<boolean> =>
						verifySecondFactor({ factor: 'recovery', code })
					}
				/>
			);
		case 'factor-enrollment':
			return (
				<FactorEnrollmentRouteView
					state={state}
					onVerifyAppCode={(code): Promise<boolean> => verifySecondFactor({ factor: 'app', code })}
				/>
			);
		case 'recovery-codes':
			return <RecoveryCodesRouteView state={state} />;
		case 'factor-refusal':
			return <FactorRefusalRouteView state={state} />;
		case 'device-sign-in':
			return <DeviceSignInRouteView state={state} />;
		case 'auth-error':
			return <AuthErrorRouteView state={state} />;
		case 'consent-notice':
			return <ConsentNoticeRouteView state={state} />;
		case 'organization-people':
			return (
				<CeremonyFrame wide>
					<OrganizationPeople
						key={state.organizationId}
						organizationId={state.organizationId}
						organizationName={state.organizationName}
						transport={organizationPeopleTransport}
					/>
				</CeremonyFrame>
			);
		case 'organization-admin':
			return <OrganizationAdminShellRoute state={state} />;
		case 'signed-in-navigation': {
			const active = state.navigation.activeOrganization;
			return (
				<SignedInNavigation
					navigation={state.navigation}
					passkeyPorts={passkeyManagementPorts}
					people={
						<OrganizationPeople
							key={active.organizationId}
							organizationId={active.organizationId}
							organizationName={active.organizationName}
							transport={
								active.role === 'owner' ? ownerPeopleTransport : organizationPeopleTransport
							}
						/>
					}
					linkedAccountsPorts={linkedAccountsPorts}
				/>
			);
		}
		case 'device-approval':
			return (
				<DeviceApprovalFrame>
					<DeviceApproval
						state={state.device}
						organizationName={state.navigation.activeOrganization.organizationName}
						mode={{
							kind: 'interactive',
							personLink: personLinkCallPorts,
							onSessionEnded: (path: string): void => location.assign(path),
							confirmPasskey: confirmBrowserPasskey,
							verifyAppCode: (code): Promise<boolean> =>
								verifySecondFactor({ factor: 'app', code }),
							verifyRecoveryCode: (code): Promise<boolean> =>
								verifySecondFactor({ factor: 'recovery', code }),
						}}
					/>
				</DeviceApprovalFrame>
			);
		default: {
			const unhandled = state satisfies never;
			throw new Error(`Unhandled sign-in island state: ${JSON.stringify(unhandled)}`);
		}
	}
}

interface MountedIsland {
	readonly root: HTMLElement;
	readonly state: SignInIslandState;
}

let pageTree: {
	readonly container: HTMLElement;
	readonly reactRoot: Root;
	readonly islands: MountedIsland[];
} | null = null;

const mountedIslandAttribute = 'data-sign-in-island-mounted';

/** Mounts the page's client SPA roots idempotently with a single React tree + ToastRegion. */
export function mountSignInIslands(page: Document): void {
	if (pageTree !== null && !pageTree.container.isConnected) {
		pageTree.reactRoot.unmount();
		pageTree = null;
	}
	const added: MountedIsland[] = [];
	for (const root of page.querySelectorAll<HTMLElement>(`[${signInIslandAttribute}]`)) {
		if (
			root.hasAttribute(mountedIslandAttribute) ||
			pageTree?.islands.some((island) => island.root === root)
		) {
			continue;
		}
		const parsedState = signInIslandStateSchema.safeParse(
			JSON.parse(root.dataset['islandState'] ?? 'null'),
		);
		if (!parsedState.success) continue;
		root.replaceChildren();
		root.setAttribute(mountedIslandAttribute, '');
		added.push({ root, state: parsedState.data });
	}
	if (added.length === 0) return;
	if (pageTree === null) {
		const container = page.createElement('div');
		page.body.append(container);
		pageTree = { container, reactRoot: createRoot(container), islands: [] };
	}
	pageTree.islands.push(...added);
	pageTree.reactRoot.render(
		<>
			{pageTree.islands.map((island, index) =>
				createPortal(<SignInPageContent state={island.state} />, island.root, String(index)),
			)}
			<ToastRegion />
		</>,
	);
}
