import type {
	ComposerDestination,
	ComposerProxyRequest,
	KnownPasskeySummary,
	KnownWorkspaceSummary,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
/** @jsxImportSource react */
import { SwitchboardRequestBarPanel } from '@agent-collaboration/switchboard-auth-ui/composer';
import type { ComposerApprovalSummaryItem } from '@agent-collaboration/switchboard-auth-ui/registry';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';

export interface LiveRequestBarProps {
	readonly navigation: SignedInNavigationState;
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	readonly onNavigate?: (href: string) => void;
	readonly onCommitCreateWorkspace?: (input: {
		readonly name: string;
		readonly description: string;
	}) => Promise<void> | void;
	readonly onCommitRemovePasskey?: (passkey: KnownPasskeySummary) => Promise<void> | void;
	/** Observes Request Bar engagement (page dimmed while the bar owns attention). */
	readonly onEngagedChange?: (engaged: boolean) => void;
	/** The signed-in page beneath the bar; dimmed and click-to-return while the bar is engaged. */
	readonly children?: React.ReactNode;
	/** The bar's input, focused by the shell's top-bar `⌘` / `⌘K` controls. */
	readonly requestBarInputRef?: React.RefObject<HTMLInputElement | null>;
}

const LIVE_COMPOSER_HREFS: Readonly<Record<ComposerDestination, string>> = {
	approvals: '/approvals',
	workspaces: '/organization-admin',
	people: '/people',
	security: '/me',
};

function composerDestinationForPage(page: SignedInNavigationState['page']): ComposerDestination {
	switch (page) {
		case '/approvals':
		case '/device':
			return 'approvals';
		case '/organization-admin':
			return 'workspaces';
		case '/people':
			return 'people';
		case '/me':
			return 'security';
		default:
			return page satisfies never;
	}
}

async function readComposeErrorMessage(response: Response): Promise<string> {
	try {
		const raw: unknown = await response.json();
		if (typeof raw === 'object' && raw !== null) {
			if ('message' in raw && typeof raw.message === 'string' && raw.message.trim().length > 0) {
				return raw.message;
			}
			if (
				'error' in raw &&
				typeof raw.error === 'object' &&
				raw.error !== null &&
				'message' in raw.error &&
				typeof raw.error.message === 'string' &&
				raw.error.message.trim().length > 0
			) {
				return raw.error.message;
			}
		}
	} catch {
		// Fall back to HTTP status description below.
	}
	return `Composer request failed with HTTP ${String(response.status)}.`;
}

/**
 * Live browser Request Bar mounted inside `LiveSwitchboardShell` across signed-in destinations.
 * Streams validated typed NDJSON (`root`/`section`/`escalate`/`done`) from same-origin
 * `POST /api/ui/compose` with `AbortSignal` cancellation on organization switches and routes
 * `detail-drawer` views into `DetailDrawerHost` and proposals to trusted handlers only.
 */
export function LiveRequestBar({
	navigation,
	knownWorkspaces = [],
	knownPasskeys = [],
	onNavigate,
	onCommitCreateWorkspace,
	onCommitRemovePasskey,
	onEngagedChange,
	children,
	requestBarInputRef,
}: LiveRequestBarProps): React.ReactElement {
	const navigate = React.useCallback(
		(href: string): void => {
			if (onNavigate !== undefined) {
				onNavigate(href);
				return;
			}
			location.assign(href);
		},
		[onNavigate],
	);

	const pendingApprovals = React.useMemo(
		(): readonly ComposerApprovalSummaryItem[] =>
			(navigation.pendingDevices ?? []).map((device) => ({
				id: device.userCode,
				kind: 'machine-login',
				title: device.machineLabel,
				subtitle: `Code ${device.userCode}`,
			})),
		[navigation.pendingDevices],
	);

	const handleComposeStream = React.useCallback(
		async (
			request: ComposerProxyRequest,
			signal: AbortSignal,
		): Promise<ReadableStream<Uint8Array>> => {
			const response = await fetch('/api/ui/compose', {
				method: 'POST',
				credentials: 'same-origin',
				headers: {
					'content-type': 'application/json',
					accept: 'application/x-ndjson',
				},
				body: JSON.stringify(request),
				signal,
			});
			if (!response.ok) {
				throw new Error(await readComposeErrorMessage(response));
			}
			if (response.body === null) {
				throw new Error('Composer response did not include a readable stream.');
			}
			return response.body;
		},
		[],
	);

	const handleOpenDestination = React.useCallback(
		(destination: ComposerDestination): void => {
			navigate(LIVE_COMPOSER_HREFS[destination]);
		},
		[navigate],
	);

	const handleCommitCreateWorkspace = React.useCallback(
		async (input: { readonly name: string; readonly description: string }): Promise<void> => {
			if (onCommitCreateWorkspace !== undefined) {
				await onCommitCreateWorkspace(input);
				return;
			}
			const params = new URLSearchParams({ createWorkspace: input.name });
			if (input.description.trim().length > 0) {
				params.set('createWorkspaceDescription', input.description);
			}
			navigate(`/organization-admin?${params.toString()}`);
		},
		[navigate, onCommitCreateWorkspace],
	);

	const handleCommitRemovePasskey = React.useCallback(
		async (passkey: KnownPasskeySummary): Promise<void> => {
			if (onCommitRemovePasskey !== undefined) {
				await onCommitRemovePasskey(passkey);
				return;
			}
			navigate('/me');
		},
		[navigate, onCommitRemovePasskey],
	);

	return (
		<SwitchboardRequestBarPanel
			orgKey={navigation.activeOrganization.organizationId}
			destination={composerDestinationForPage(navigation.page)}
			organizationName={navigation.activeOrganization.organizationName}
			viewerRole={navigation.activeOrganization.role === 'owner' ? 'owner' : 'member'}
			knownWorkspaces={knownWorkspaces}
			knownPasskeys={knownPasskeys}
			pendingApprovalCount={navigation.pendingDevices?.length ?? 0}
			pendingApprovals={pendingApprovals}
			onComposeStream={handleComposeStream}
			onOpenDestination={handleOpenDestination}
			onCommitCreateWorkspace={handleCommitCreateWorkspace}
			onCommitRemovePasskey={handleCommitRemovePasskey}
			{...(onEngagedChange === undefined ? {} : { onEngagedChange })}
			{...(children === undefined ? {} : { pageContent: children })}
			{...(requestBarInputRef === undefined ? {} : { requestBarInputRef })}
		/>
	);
}
