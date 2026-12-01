/** @jsxImportSource react */
/** Browser entry for the sign-in pages: Better Auth UI components rendered
 * into the server's island roots. The server-rendered native controls inside
 * each root stay as the no-script fallback; Better Auth's endpoints still
 * decide every effect. */
// First: no schema may be constructed before zod's JIT is switched off.
import '#sign-in-core/pages/islands/zod-without-jit';
import {
	AuthProvider,
	BackupCodes,
	ConfirmSecondFactorStep,
	EnableTwoFactorStep,
	PasskeyManager,
	PasskeyButton,
	passkeyPlugin,
	twoFactorPlugin,
} from '@agent-collaboration/auth-ui';
import { Button } from '@agent-collaboration/tool-access-ui/ui/button';
import { Card, CardContent } from '@agent-collaboration/tool-access-ui/ui/card';
import { Toaster } from '@agent-collaboration/tool-access-ui/ui/sonner';
import { passkeyClient } from '@better-auth/passkey/client';
import { QueryClient } from '@tanstack/react-query';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { useLayoutEffect, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

import type {
	OrganizationPeopleListRequest,
	OrganizationPersonLookupRequest,
} from '#sign-in-core/contracts/organization-membership';
import {
	openBrowserPersonLink,
	mintBrowserUuidV7,
} from '#sign-in-core/pages/islands/browser-person-link';
import { DeviceApproval } from '#sign-in-core/pages/islands/device-approval';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import { OrganizationAdmin } from '#sign-in-core/pages/islands/organization-admin';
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
import { attachPasskeySignInTurnstile } from '#sign-in-core/pages/islands/passkey-sign-in-turnstile';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import { PersonOrganizationChoice } from '#sign-in-core/pages/islands/person-organization-choice';
import {
	signInIslandAttribute,
	signInIslandStateSchema,
	type SignInIslandState,
} from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	OrganizationSwitcher,
	SignedInNavigation,
} from '#sign-in-core/pages/islands/signed-in-navigation';
import { SignedInShell } from '#sign-in-core/pages/signed-in-shell';

const authClient = createAuthClient({
	plugins: [twoFactorClient(), passkeyClient()],
	fetchOptions: { onRequest: attachPasskeySignInTurnstile },
});
const queryClient = new QueryClient();

/** Sign-in's own step-up routes; any failure to confirm counts as not confirmed. */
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

/** One people change on sign-in's organization routes, read as the people page reports it. */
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

/** Stable across island renders so another island mounting cannot restart a pending read. */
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

/** An owner's `/people`: the same reads, plus inviting and removing members. */
const ownerPeopleTransport: OrganizationPeopleTransport = {
	...organizationPeopleTransport,
	management: {
		invite: (request) => postPeopleChange('/api/auth/organization/invite-member', request),
		removeMember: (request) => postPeopleChange('/api/auth/organization/remove-member', request),
		verifySecondFactor,
		confirmPasskey: confirmBrowserPasskey,
	},
};

/**
 * Stable across island renders. Each link mints a web token at the page's own sign-in origin and
 * dials central's `/ws/web` from the answer.
 */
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

/** `/me`'s linked accounts: the same step-up as the admin and People pages. Stable across renders. */
const linkedAccountsPorts: LinkedAccountsPorts = {
	fetch: (input, init) => fetch(input, init),
	assign: (url): void => location.assign(url),
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
};

/** The sign-in service's audited passkey removal route (not Better Auth's delete). */
async function removePasskey(passkeyId: string): Promise<void> {
	const result = await authClient.$fetch('/passkey/remove', {
		method: 'POST',
		body: { id: passkeyId },
	});
	if (result.error !== null) throw new Error('Passkey removal was refused');
}

function NavigationLink(props: {
	readonly href: string;
	readonly className?: string;
	readonly children?: ReactNode;
}): ReactElement {
	return (
		<a href={props.href} className={props.className}>
			{props.children}
		</a>
	);
}

function PagePasskeyManager(): ReactElement {
	return (
		<PasskeyManager
			removePasskey={removePasskey}
			labels={{
				empty: 'No passkeys yet.',
				add: 'Add passkey',
				rename: 'Rename',
				save: 'Save',
				cancel: 'Cancel',
				remove: 'Remove',
				name: 'Passkey name',
				unnamed: 'Passkey',
				failed:
					"That passkey change didn't complete. If it was cancelled, try again; if it needs a recent confirmation, confirm with your app first.",
			}}
		/>
	);
}

function SignInPageContent({ state }: { readonly state: SignInIslandState }): ReactElement {
	switch (state.kind) {
		case 'passkey-sign-in':
			return <PasskeyButton autoFill={false} variant="default" />;
		case 'second-factor-enrollment':
			return (
				<EnableTwoFactorStep
					onFinished={() => location.assign(state.ownerReadyLocation)}
					labels={{
						start: 'Set up authenticator app',
						startDescription:
							'Use an authenticator app on your phone. You will scan a code, enter the six digits it shows, then save your recovery codes.',
						scanDescription: 'Scan this with your authenticator app, then enter the code it shows.',
						verify: 'Confirm app',
						savedCodes: "I've saved my recovery codes",
					}}
				/>
			);
		case 'second-factor-confirmation':
			return (
				<ConfirmSecondFactorStep
					onConfirmed={() => location.assign(state.ownerReadyLocation)}
					onConfirmPasskey={confirmBrowserPasskey}
					labels={{
						appCodeDescription:
							"Enter the code from your authenticator app to confirm it's you before making a change.",
						confirm: 'Confirm',
						recoveryCode: 'Recovery code',
						recoveryCodeDescription:
							'Enter one of the recovery codes you saved when you set up your app. Each code works once.',
						useRecoveryCode: 'Use a recovery code instead',
						useAppCode: 'Use your authenticator app instead',
					}}
				/>
			);
		case 'person-organization-choice':
			return (
				<PersonOrganizationChoice
					choices={state.choices}
					activeOrganizationId={state.activeOrganizationId}
				/>
			);
		case 'organization-people':
			return (
				<OrganizationPeople
					key={state.organizationId}
					organizationId={state.organizationId}
					organizationName={state.organizationName}
					transport={organizationPeopleTransport}
				/>
			);
		case 'organization-admin': {
			const admin = (
				<OrganizationAdmin
					organizationId={state.organizationId}
					organizationName={state.organizationName}
					operationId={state.operationId}
					showPeopleLink={state.showPeopleLink}
					ports={organizationAdminPorts}
				/>
			);
			return state.navigation === undefined ? (
				admin
			) : (
				<SignedInShell
					state={state.navigation}
					switcher={<OrganizationSwitcher navigation={state.navigation} />}
				>
					{admin}
				</SignedInShell>
			);
		}
		case 'passkey-management':
			return <PagePasskeyManager />;
		case 'signed-in-navigation': {
			const active = state.navigation.activeOrganization;
			return (
				<SignedInNavigation
					navigation={state.navigation}
					passkeys={<PagePasskeyManager />}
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
				<SignedInShell
					state={state.navigation}
					switcher={<OrganizationSwitcher navigation={state.navigation} />}
				>
					<DeviceApproval
						state={state.device}
						mode={{
							kind: 'interactive',
							personLink: personLinkCallPorts,
							onSessionEnded: (path: string): void => location.assign(path),
							confirmPasskey: confirmBrowserPasskey,
						}}
					/>
				</SignedInShell>
			);
		case 'recovery-codes':
			return (
				<Card>
					<CardContent className="flex flex-col gap-4">
						<BackupCodes codes={[...state.codes]} />
						<Button className="w-full" onClick={() => location.assign(state.ownerReadyLocation)}>
							I've saved my recovery codes
						</Button>
					</CardContent>
				</Card>
			);
		default: {
			const unhandled = state satisfies never;
			throw new Error(`Unhandled sign-in island state: ${JSON.stringify(unhandled)}`);
		}
	}
}

function IslandProviders({
	children,
	continueLocation,
}: {
	readonly children: ReactNode;
	readonly continueLocation: string;
}): ReactElement {
	return (
		<AuthProvider
			authClient={authClient}
			queryClient={queryClient}
			navigate={({ to }) => location.assign(to)}
			Link={NavigationLink}
			plugins={[twoFactorPlugin({ allowPasswordless: true }), passkeyPlugin({ autoFill: false })]}
			redirectTo={continueLocation}
		>
			{children}
		</AuthProvider>
	);
}

interface MountedIsland {
	readonly root: HTMLElement;
	readonly portal: HTMLElement;
	readonly state: SignInIslandState;
}

function CommittedSignInIsland({ island }: { readonly island: MountedIsland }): ReactElement {
	useLayoutEffect(() => {
		if (island.portal === island.root) return;
		// Swap the shell only once its interactive controls have committed.
		// The hidden portal and the server fallback cannot both be painted.
		island.root.replaceChildren(island.portal);
		island.portal.removeAttribute('hidden');
		island.root.setAttribute(mountedIslandAttribute, '');
	}, [island]);
	return <SignInPageContent state={island.state} />;
}

/** The React tree of the document currently shown. A factor form replaces the
 * page with document.write, which keeps this window and so this module: its
 * old container is then gone, and the next mount starts a new tree. */
let pageTree: {
	readonly container: HTMLElement;
	readonly reactRoot: Root;
	readonly islands: MountedIsland[];
} | null = null;

const mountedIslandAttribute = 'data-sign-in-island-mounted';

/** Mounts the page's island roots. Each page calls it from its inline module
 * bootstrap, including a page a factor form writes: the bundle is evaluated
 * once per window, so mounting cannot be an import side effect. Idempotent: a
 * root already mounted is skipped. One tree per page, with each root a portal
 * under one auth provider, so one ErrorToaster watches the shared query
 * client and a failure is toasted at most once. */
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
		)
			continue;
		const parsedState = signInIslandStateSchema.safeParse(
			JSON.parse(root.dataset['islandState'] ?? 'null'),
		);
		if (!parsedState.success) continue;
		if (
			parsedState.data.kind === 'signed-in-navigation' ||
			parsedState.data.kind === 'device-approval' ||
			(parsedState.data.kind === 'organization-admin' && parsedState.data.navigation !== undefined)
		) {
			const portal = page.createElement('div');
			portal.hidden = true;
			root.append(portal);
			added.push({ root, portal, state: parsedState.data });
		} else {
			root.replaceChildren();
			root.setAttribute(mountedIslandAttribute, '');
			added.push({ root, portal: root, state: parsedState.data });
		}
	}
	if (added.length === 0) return;
	if (pageTree === null) {
		const container = page.createElement('div');
		page.body.append(container);
		pageTree = { container, reactRoot: createRoot(container), islands: [] };
	}
	pageTree.islands.push(...added);
	const passkeyState = pageTree.islands.find(
		(island) => island.state.kind === 'passkey-sign-in',
	)?.state;
	pageTree.reactRoot.render(
		<IslandProviders
			continueLocation={
				passkeyState?.kind === 'passkey-sign-in' ? passkeyState.continueLocation : '/owner-ready'
			}
		>
			{pageTree.islands.map((island, index) =>
				createPortal(<CommittedSignInIsland island={island} />, island.portal, String(index)),
			)}
			<Toaster />
		</IslandProviders>,
	);
}
