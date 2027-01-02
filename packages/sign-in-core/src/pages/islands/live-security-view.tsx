import {
	SecurityPanel,
	type PasskeyListItem,
	type TotpStatus,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { Alert, AlertDescription, toast } from '@agent-collaboration/switchboard-ui';
import {
	Suspense,
	useState,
	useContext,
	useCallback,
	useMemo,
	useSyncExternalStore,
	type ReactElement,
} from 'react';
import { z } from 'zod';

import { signOutFailureMessage } from '#sign-in-core/contracts/sign-in-navigation';
import {
	LinkedAccounts,
	type LinkedAccountsPorts,
} from '#sign-in-core/pages/islands/linked-accounts';

import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
import {
	useConfirmationQueue,
	useMountedRef,
	createIslandStore,
	usePublishedValue,
} from './island-subscriptions';
import { postSignOut, SessionContext } from './signed-in-session';

const loadCeremonyModule = (): Promise<
	typeof import('@agent-collaboration/switchboard-auth-ui/ceremony')
> => import('@agent-collaboration/switchboard-auth-ui/ceremony');
const FactorSetupView = lazyChunk(async () => ({
	default: (await loadCeremonyModule()).FactorSetupView,
}));
const RecoveryCodesView = lazyChunk(async () => ({
	default: (await loadCeremonyModule()).RecoveryCodesView,
}));
export type PasskeyMutationResult = boolean | 'step-up-required';

export interface PasskeyManagementPorts {
	readonly list: () => Promise<readonly PasskeyListItem[]>;
	readonly add: () => Promise<PasskeyMutationResult>;
	readonly rename: (passkeyId: string, name: string) => Promise<PasskeyMutationResult>;
	readonly remove: (passkeyId: string) => Promise<PasskeyMutationResult>;
}

const factorEnrollmentReplySchema = z.object({
	totpURI: z.string().startsWith('otpauth://totp/'),
	backupCodes: z.array(z.string().min(1)).min(1),
});

const backupCodesReplySchema = z.object({
	backupCodes: z.array(z.string().min(1)).min(1),
});

const sessionTotpStatusSchema = z
	.object({
		user: z
			.object({
				twoFactorEnabled: z.boolean().nullable().optional(),
			})
			.nullable()
			.optional(),
	})
	.nullable();

type FactorModalState =
	| { readonly kind: 'none' }
	| {
			readonly kind: 'totp-setup';
			readonly totpURI: string;
			readonly setupKey: string;
			readonly backupCodes: readonly string[];
			readonly verifying: boolean;
			readonly error: string | null;
	  }
	| { readonly kind: 'recovery-codes'; readonly codes: readonly string[] };

const passkeyFailureMessage =
	"That passkey change didn't complete. If it was cancelled, try again; if it needs a recent confirmation, confirm with your app first.";

const factorRefusedMessage =
	'The change was refused. Confirm with your current app, passkey or a recovery code, then try again.';

interface PasskeyListing {
	readonly items: readonly PasskeyListItem[];
	readonly loading: boolean;
	readonly error: string | null;
}

function createPasskeyListing(
	ports: PasskeyManagementPorts,
	onChanged: ((items: readonly PasskeyListItem[]) => void) | undefined,
): {
	readonly subscribe: (notify: () => void) => () => void;
	readonly getSnapshot: () => PasskeyListing;
	readonly reload: () => Promise<void>;
} {
	let generation = 0;
	let refresh: (() => Promise<void>) | undefined;
	const store = createIslandStore<PasskeyListing>(
		{ items: [], loading: true, error: null },
		(publish) => {
			let items: readonly PasskeyListItem[] = [];
			refresh = async () => {
				const read = ++generation;
				publish({ items, loading: true, error: null });
				try {
					const next = await ports.list();
					if (read !== generation) return;
					items = next;
					publish({ items, loading: false, error: null });
					onChanged?.(items);
				} catch {
					if (read === generation)
						publish({
							items,
							loading: false,
							error: 'Passkeys are unavailable. Refresh to try again.',
						});
				}
			};
			void refresh();
			return () => {
				generation += 1;
				refresh = undefined;
			};
		},
	);
	return { ...store, reload: () => refresh?.() ?? Promise.resolve() };
}

export function LiveSecurityView(props: {
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	readonly onPasskeysChanged?: (passkeys: readonly PasskeyListItem[]) => void;
	readonly refreshVersion?: number;
	readonly onRefreshingChange?: (loading: boolean) => void;
}): ReactElement {
	const [passkeyBusy, setPasskeyBusy] = useState(false);
	const [passkeyError, setPasskeyError] = useState<string | null>(null);
	const [changedTotp, setTotpStatus] = useState<TotpStatus>();
	const [factorModal, setFactorModal] = useState<FactorModalState>({ kind: 'none' });
	const [factorStatus, setFactorStatus] = useState<string | null>(null);
	const [factorNeedsOwnerReadyFallback, setFactorNeedsOwnerReadyFallback] = useState(false);
	const { shown: stepUpShown, request, finish: finishConfirmation } = useConfirmationQueue();
	const session = useContext(SessionContext);
	const [signOutBusy, setSignOutBusy] = useState(false);
	const [signOutError, setSignOutError] = useState<string | null>(null);
	const mounted = useMountedRef();

	const verifySecondFactor = props.linkedAccountsPorts.verifySecondFactor;
	const confirmPasskey = props.linkedAccountsPorts.confirmPasskey;
	const requestFetch = props.linkedAccountsPorts.fetch;

	const confirmSecondFactor = useCallback((): Promise<boolean> => {
		if (verifySecondFactor === undefined) return Promise.resolve(false);
		return request();
	}, [verifySecondFactor, request]);

	const onPasskeysChanged = props.onPasskeysChanged;
	const sessionStatus = useMemo(
		() =>
			createIslandStore<TotpStatus>('loading', (publish) => {
				void requestFetch('/api/auth/get-session', {
					method: 'GET',
					credentials: 'same-origin',
				})
					.then(async (response): Promise<TotpStatus> => {
						if (!response.ok) return 'unavailable';
						const parsed = sessionTotpStatusSchema.safeParse(
							await response.json().catch((): null => null),
						);
						if (!parsed.success || typeof parsed.data?.user?.twoFactorEnabled !== 'boolean') {
							return 'unavailable';
						}
						return parsed.data.user.twoFactorEnabled ? 'enrolled' : 'unenrolled';
					})
					.catch((): TotpStatus => 'unavailable')
					.then(publish);
				return () => {};
			}),
		[requestFetch],
	);
	const initialTotp = useSyncExternalStore(
		sessionStatus.subscribe,
		sessionStatus.getSnapshot,
		sessionStatus.getSnapshot,
	);
	const totpStatus = changedTotp ?? initialTotp;

	const listRequest = useMemo(
		() => ({ ports: props.passkeyPorts, version: props.refreshVersion }),
		[props.passkeyPorts, props.refreshVersion],
	);
	const listing = useMemo(
		() => createPasskeyListing(listRequest.ports, onPasskeysChanged),
		[listRequest, onPasskeysChanged],
	);
	const {
		items: passkeys,
		loading: passkeysLoading,
		error: passkeyListError,
	} = useSyncExternalStore(listing.subscribe, listing.getSnapshot, listing.getSnapshot);
	usePublishedValue(passkeysLoading, props.onRefreshingChange);
	const reloadPasskeys = listing.reload;

	async function postFactorWithStepUp(path: string, body: unknown): Promise<Response | null> {
		const send = (): Promise<Response> =>
			requestFetch(path, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			});
		const first = await send();
		if (!mounted.current) return null;
		if (first.status !== 403) return first;
		if (verifySecondFactor === undefined) {
			setFactorNeedsOwnerReadyFallback(true);
			return first;
		}
		const confirmed = await confirmSecondFactor();
		if (!mounted.current) return null;
		if (!confirmed) return first;
		return send();
	}

	async function runPasskeyMutationWithStepUp(
		mutate: () => Promise<PasskeyMutationResult>,
	): Promise<boolean> {
		const first = await mutate();
		if (!mounted.current) return false;
		if (first !== 'step-up-required') return first;
		if (verifySecondFactor === undefined) {
			setFactorNeedsOwnerReadyFallback(true);
			return false;
		}
		const confirmed = await confirmSecondFactor();
		if (!mounted.current || !confirmed) return false;
		return (await mutate()) === true;
	}

	async function handleAddPasskey(): Promise<void> {
		if (passkeyBusy) return;
		setPasskeyBusy(true);
		setPasskeyError(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
			const ok = await runPasskeyMutationWithStepUp(() => props.passkeyPorts.add());
			if (!mounted.current) return;
			if (!ok) {
				setPasskeyError(passkeyFailureMessage);
			} else {
				toast.success('Passkey added');
				await reloadPasskeys();
			}
		} catch {
			if (mounted.current) setPasskeyError(passkeyFailureMessage);
		} finally {
			if (mounted.current) setPasskeyBusy(false);
		}
	}

	async function handleRenamePasskey(passkeyId: string, nextName: string): Promise<boolean> {
		setPasskeyError(null);
		setFactorNeedsOwnerReadyFallback(false);
		const ok = await runPasskeyMutationWithStepUp(() =>
			props.passkeyPorts.rename(passkeyId, nextName),
		);
		if (!mounted.current) return false;
		if (ok) {
			toast.success('Passkey renamed');
			await reloadPasskeys();
		} else {
			setPasskeyError(passkeyFailureMessage);
		}
		return ok;
	}

	async function handleRemovePasskey(passkey: PasskeyListItem): Promise<void> {
		if (passkeyBusy) return;
		setPasskeyBusy(true);
		setPasskeyError(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
			const ok = await runPasskeyMutationWithStepUp(() => props.passkeyPorts.remove(passkey.id));
			if (!mounted.current) return;
			if (!ok) {
				setPasskeyError(passkeyFailureMessage);
			} else {
				toast.success(`Removed ${passkey.name}`);
				await reloadPasskeys();
			}
		} catch {
			if (mounted.current) setPasskeyError(passkeyFailureMessage);
		} finally {
			if (mounted.current) setPasskeyBusy(false);
		}
	}

	async function prepareCeremony(): Promise<boolean> {
		try {
			await loadCeremonyModule();
			return mounted.current;
		} catch {
			void session?.bundleRecovery?.reportChunkLoadFailure();
			return false;
		}
	}
	async function handleStartReplacementTotp(): Promise<void> {
		setFactorStatus(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
			if (!(await prepareCeremony())) {
				if (mounted.current)
					setFactorStatus('Authenticator setup is unavailable. Reload the page and try again.');
				return;
			}
			const response = await postFactorWithStepUp('/api/auth/two-factor/enable', {
				method: 'totp',
			});
			if (response === null || !mounted.current) return;
			if (response.status === 429) {
				setFactorStatus('Wait a minute before trying again.');
				return;
			}
			if (!response.ok) {
				setFactorStatus(factorRefusedMessage);
				return;
			}
			const parsed = factorEnrollmentReplySchema.safeParse(await response.json());
			if (!parsed.success) {
				setFactorStatus('Authenticator setup is unavailable. Reload the page and try again.');
				return;
			}
			const secret = new URL(parsed.data.totpURI).searchParams.get('secret') ?? '';
			setFactorModal({
				kind: 'totp-setup',
				totpURI: parsed.data.totpURI,
				setupKey: secret,
				backupCodes: parsed.data.backupCodes,
				verifying: false,
				error: null,
			});
		} catch {
			if (mounted.current)
				setFactorStatus('Authenticator setup is unavailable. Reload the page and try again.');
		}
	}

	async function handleVerifyReplacementTotp(code: string): Promise<void> {
		setFactorModal((current) =>
			current.kind === 'totp-setup' ? { ...current, verifying: true, error: null } : current,
		);
		try {
			const response = await requestFetch('/api/auth/two-factor/verify-totp', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code }),
			});
			if (!mounted.current) return;
			if (!response.ok) {
				setFactorModal((current) =>
					current.kind === 'totp-setup'
						? { ...current, verifying: false, error: 'Invalid code' }
						: current,
				);
				toast.error('Invalid code');
				return;
			}
			setTotpStatus('enrolled');
			toast.success('Authenticator app updated');
			setFactorModal((current) =>
				current.kind === 'totp-setup'
					? { kind: 'recovery-codes', codes: current.backupCodes }
					: { kind: 'none' },
			);
		} catch {
			if (!mounted.current) return;
			setFactorModal((current) =>
				current.kind === 'totp-setup'
					? { ...current, verifying: false, error: 'Verification failed. Try again.' }
					: current,
			);
		}
	}

	async function handleRemoveApp(): Promise<void> {
		setFactorStatus(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
			const response = await postFactorWithStepUp('/api/auth/two-factor/remove-app', {});
			if (response === null || !mounted.current) return;
			if (!response.ok) {
				setFactorStatus(factorRefusedMessage);
				return;
			}
			setTotpStatus('unenrolled');
			toast.success('Authenticator app removed');
		} catch {
			if (mounted.current)
				setFactorStatus('Authenticator removal is unavailable. Reload the page and try again.');
		}
	}

	async function handleRegenerateCodes(): Promise<void> {
		setFactorStatus(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
			if (!(await prepareCeremony())) {
				if (mounted.current)
					setFactorStatus('Recovery codes unavailable. Reload the page and try again.');
				return;
			}
			const response = await postFactorWithStepUp('/api/auth/two-factor/generate-backup-codes', {});
			if (response === null || !mounted.current) return;
			if (response.status === 429) {
				setFactorStatus('Wait a minute before trying again.');
				return;
			}
			if (!response.ok) {
				setFactorStatus(factorRefusedMessage);
				return;
			}
			const parsed = backupCodesReplySchema.safeParse(await response.json());
			if (!parsed.success) {
				setFactorStatus('Recovery codes unavailable. Reload the page and try again.');
				return;
			}
			setFactorModal({ kind: 'recovery-codes', codes: parsed.data.backupCodes });
		} catch {
			if (mounted.current)
				setFactorStatus('Recovery codes unavailable. Reload the page and try again.');
		}
	}

	function handleSignOut(): void {
		if (signOutBusy) return;
		setSignOutBusy(true);
		setSignOutError(null);
		void (
			session
				? session.signOut()
				: postSignOut(requestFetch).then(() => location.replace('/sign-in'))
		).catch((): void => {
			if (!mounted.current) return;
			setSignOutBusy(false);
			setSignOutError(signOutFailureMessage);
		});
	}

	if (factorModal.kind === 'totp-setup') {
		return (
			<ChunkErrorBoundary onRetry={FactorSetupView.retry}>
				<Suspense
					fallback={
						<div role="status" aria-busy="true">
							Loading authenticator setup…
						</div>
					}
				>
					<FactorSetupView
						activeTab="totp"
						onTabChange={(): void => undefined}
						totpUri={factorModal.totpURI}
						setupKey={factorModal.setupKey}
						backupCodes={factorModal.backupCodes}
						totpPending={factorModal.verifying}
						errorMessage={factorModal.error}
						onAddPasskey={(): void => {
							void handleAddPasskey();
						}}
						onVerifyTotp={(code): void => {
							void handleVerifyReplacementTotp(code);
						}}
						onCopySetupKey={(key): void => {
							void navigator.clipboard?.writeText(key);
							toast.success('Setup key copied');
						}}
						onDismiss={(): void => {
							setFactorModal({ kind: 'none' });
						}}
					/>
				</Suspense>
			</ChunkErrorBoundary>
		);
	}

	if (factorModal.kind === 'recovery-codes') {
		return (
			<ChunkErrorBoundary onRetry={RecoveryCodesView.retry}>
				<Suspense
					fallback={
						<div role="status" aria-busy="true">
							Loading recovery codes…
						</div>
					}
				>
					<RecoveryCodesView
						codes={factorModal.codes}
						onContinue={(): void => {
							setFactorModal({ kind: 'none' });
						}}
						onCopy={(): void => {
							toast.success('Recovery codes copied');
						}}
					/>
				</Suspense>
			</ChunkErrorBoundary>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			{factorStatus !== null ? (
				<Alert role="alert" variant="destructive">
					<AlertDescription>
						{factorStatus}{' '}
						{factorNeedsOwnerReadyFallback ? (
							<a href="/owner-ready" className="font-medium underline underline-offset-4">
								Confirm it&apos;s you
							</a>
						) : null}
					</AlertDescription>
				</Alert>
			) : null}
			<SecurityPanel
				passkeys={passkeys}
				passkeysLoading={passkeysLoading}
				passkeyListErrorMessage={passkeyListError}
				passkeyBusy={passkeyBusy}
				passkeyErrorMessage={passkeyError}
				onRetryPasskeys={(): void => {
					void reloadPasskeys();
				}}
				totpStatus={totpStatus}
				stepUpSlot={
					stepUpShown && verifySecondFactor !== undefined ? (
						<StepUpConfirmation
							verify={verifySecondFactor}
							{...(confirmPasskey === undefined ? {} : { confirmPasskey })}
							finish={finishConfirmation}
						/>
					) : undefined
				}
				onAddPasskey={(): void => {
					void handleAddPasskey();
				}}
				onRenamePasskey={handleRenamePasskey}
				onRemovePasskey={(passkey): void => {
					void handleRemovePasskey(passkey);
				}}
				{...(totpStatus === 'enrolled' || totpStatus === 'unenrolled'
					? {
							onSetupTotp: (): void => {
								void handleStartReplacementTotp();
							},
						}
					: {})}
				{...(totpStatus === 'enrolled'
					? {
							onRemoveApp: (): void => {
								void handleRemoveApp();
							},
						}
					: {})}
				onRegenerateRecoveryCodes={(): void => {
					void handleRegenerateCodes();
				}}
				signOutBusy={signOutBusy}
				signOutErrorMessage={signOutError}
				onSignOut={handleSignOut}
				factorActionSlot={<LinkedAccounts ports={props.linkedAccountsPorts} />}
			/>
		</div>
	);
}
