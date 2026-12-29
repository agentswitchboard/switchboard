import type {
	KnownPasskeySummary,
	PasskeyListItem,
} from '@agent-collaboration/switchboard-auth-ui';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { Tabs, TabsList, TabsTrigger } from '@agent-collaboration/switchboard-ui/ui/tabs';
import { ShieldCheckIcon, KeyRoundIcon } from 'lucide-react';
import {
	Suspense,
	useSyncExternalStore,
	useState,
	useCallback,
	useMemo,
	type ReactElement,
} from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
} from '#sign-in-core/pages/islands/live-security-view';
import { LiveSwitchboardShell } from '#sign-in-core/pages/islands/live-switchboard-shell';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

import { noSnapshot } from './island-subscriptions';
import { usePersonLinkStore } from './person-link-store';
import { RouteTransitionSkeleton } from './route-transition-skeleton';

const SecuritySigningKeys = lazyChunk(() => import('./security-signing-keys'));
export type SecurityTab = 'personal' | 'signing-keys';

/** `Personal | Organization keys` in the desktop top bar; the phone's narrower bar says `Keys`. */
function SecurityViewSwitch(props: {
	readonly value: SecurityTab;
	readonly keysLabel: string;
	readonly onChange: (tab: SecurityTab) => void;
}): ReactElement {
	return (
		<Tabs
			value={props.value}
			onValueChange={(value) => {
				if (value === 'personal' || value === 'signing-keys') props.onChange(value);
			}}
		>
			<TabsList layout="fit" aria-label="Security view">
				<TabsTrigger phoneHitbox size="sm" value="personal">
					<ShieldCheckIcon className="size-3.5" aria-hidden="true" />
					Personal
				</TabsTrigger>
				<TabsTrigger phoneHitbox size="sm" value="signing-keys">
					<KeyRoundIcon className="size-3.5" aria-hidden="true" />
					{props.keysLabel}
				</TabsTrigger>
			</TabsList>
		</Tabs>
	);
}

export function SignedInSecurity(props: {
	readonly tab?: string | null;
	readonly onSelectTab?: (tab: SecurityTab) => void;
	readonly navigation: SignedInNavigationState;
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	/** Central's person link: the shell's composer posts and nudges over it. */
	readonly personLink?: PersonLinkCallPorts;
}): ReactElement {
	const { navigation, passkeyPorts, tab, onSelectTab } = props;
	const store = usePersonLinkStore();
	const canShowOrganizationKeys =
		navigation.showOrganizationAdmin &&
		store !== null &&
		store.getSnapshot().organizationId === navigation.activeOrganization.organizationId;
	const [localTab, setLocalTab] = useState<SecurityTab>('personal');
	const selectTab = onSelectTab ?? setLocalTab;
	const activeTab =
		canShowOrganizationKeys && (tab === undefined ? localTab : tab) === 'signing-keys'
			? 'signing-keys'
			: 'personal';
	const stripUnavailableTab = useCallback(() => {
		if (!canShowOrganizationKeys) {
			if (tab === 'signing-keys' && onSelectTab) onSelectTab('personal');
			else if (
				tab === undefined &&
				new URLSearchParams(window.location.search).get('tab') === 'signing-keys'
			) {
				const url = new URL(window.location.href);
				url.searchParams.delete('tab');
				window.history.replaceState(window.history.state, '', url);
			}
		}
		return (): void => {};
	}, [canShowOrganizationKeys, tab, onSelectTab]);
	useSyncExternalStore(stripUnavailableTab, noSnapshot, noSnapshot);
	const [refreshSlot, setRefreshSlot] = useState<HTMLDivElement | null>(null);
	const [phoneRefreshSlot, setPhoneRefreshSlot] = useState<HTMLDivElement | null>(null);
	const refreshHost = useMemo(() => <div ref={setRefreshSlot} />, []);
	const phoneRefreshHost = useMemo(
		() => <div className="contents" ref={setPhoneRefreshSlot} />,
		[],
	);
	const switcher = useMemo(
		() =>
			canShowOrganizationKeys ? (
				<SecurityViewSwitch value={activeTab} keysLabel="Organization keys" onChange={selectTab} />
			) : null,
		[activeTab, canShowOrganizationKeys, selectTab],
	);
	const phoneSwitcher = useMemo(
		() =>
			canShowOrganizationKeys ? (
				<SecurityViewSwitch value={activeTab} keysLabel="Keys" onChange={selectTab} />
			) : null,
		[activeTab, canShowOrganizationKeys, selectTab],
	);
	const [passkeysLoaded, setPasskeysLoaded] = useState(false);

	const [loadedPasskeys, setLoadedPasskeys] = useState<readonly KnownPasskeySummary[]>([]);
	const hasEnrolledPasskey = passkeysLoaded
		? loadedPasskeys.length > 0
		: navigation.hasEnrolledPasskey === true;
	const [passkeyRefreshVersion, setPasskeyRefreshVersion] = useState(0);
	const [refreshingPersonal, setRefreshingPersonal] = useState(false);
	const refreshPersonal = (): void => setPasskeyRefreshVersion((version) => version + 1);

	const handlePasskeysChanged = useCallback((items: readonly PasskeyListItem[]): void => {
		setPasskeysLoaded(true);
		setLoadedPasskeys(
			items.map((item) => ({
				id: item.id,
				label: item.name,
			})),
		);
	}, []);

	const agentPasskeyPorts = useMemo<Pick<PasskeyManagementPorts, 'list' | 'remove'>>(
		() => ({
			list: passkeyPorts.list,
			remove: async (id) => {
				const result = await passkeyPorts.remove(id);
				if (result === true) {
					setLoadedPasskeys((previous) => previous.filter((item) => item.id !== id));
					setPasskeyRefreshVersion((version) => version + 1);
				}
				return result;
			},
		}),
		[passkeyPorts],
	);

	return (
		<LiveSwitchboardShell
			topbarTitleSlot={switcher}
			phoneTopbarViewSlot={phoneSwitcher}
			topbarRightSlot={
				activeTab === 'signing-keys' ? (
					refreshHost
				) : (
					<TopbarRefreshButton refreshing={refreshingPersonal} onRefresh={refreshPersonal} />
				)
			}
			phoneTopbarRightSlot={
				activeTab === 'signing-keys' ? (
					phoneRefreshHost
				) : (
					<TopbarRefreshButton
						iconOnly
						refreshing={refreshingPersonal}
						onRefresh={refreshPersonal}
					/>
				)
			}
			navigation={navigation}
			knownPasskeys={loadedPasskeys}
			passkeyPorts={agentPasskeyPorts}
			{...(props.personLink === undefined ? {} : { personLink: props.personLink })}
		>
			<AgentPageLocation
				page="security"
				selection={null}
				listFilter={null}
				visibleItems={loadedPasskeys.map(({ id, label }) => ({
					itemKind: 'passkey',
					itemId: id,
					title: label,
				}))}
				availableCardKinds={
					navigation.showOrganizationAdmin
						? ['removePasskey', 'createWorkspace']
						: ['removePasskey']
				}
			/>
			{activeTab === 'signing-keys' && store ? (
				<>
					<h1 className="sr-only">Security</h1>
					<ChunkErrorBoundary onRetry={SecuritySigningKeys.retry}>
						<Suspense fallback={<RouteTransitionSkeleton label="Loading signing keys…" />}>
							<SecuritySigningKeys
								store={store}
								organizationName={navigation.activeOrganization.organizationName}
								enrolled={hasEnrolledPasskey}
								onOpenPasskeySetup={() => selectTab('personal')}
								refreshSlot={refreshSlot}
								phoneRefreshSlot={phoneRefreshSlot}
							/>
						</Suspense>
					</ChunkErrorBoundary>
				</>
			) : (
				<LiveSecurityView
					passkeyPorts={passkeyPorts}
					linkedAccountsPorts={props.linkedAccountsPorts}
					onPasskeysChanged={handlePasskeysChanged}
					refreshVersion={passkeyRefreshVersion}
					onRefreshingChange={setRefreshingPersonal}
				/>
			)}
		</LiveSwitchboardShell>
	);
}
