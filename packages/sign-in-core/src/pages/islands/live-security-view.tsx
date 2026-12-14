/** @jsxImportSource react */
import {
	SecurityPanel,
	type PasskeyListItem,
	type TotpStatus,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import { Alert, AlertDescription, toast } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import { z } from 'zod';

import { signOutFailureMessage } from '#sign-in-core/contracts/sign-in-navigation';
import {
	LinkedAccounts,
	type LinkedAccountsPorts,
} from '#sign-in-core/pages/islands/linked-accounts';

import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
import { postSignOut, SessionContext } from './signed-in-session';

const FactorSetupView = React.lazy(async () => ({
	default: (await import('@agent-collaboration/switchboard-auth-ui/ceremony')).FactorSetupView,
}));
const RecoveryCodesView = React.lazy(async () => ({
	default: (await import('@agent-collaboration/switchboard-auth-ui/ceremony')).RecoveryCodesView,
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

export function LiveSecurityView(props: {
	readonly passkeyPorts: PasskeyManagementPorts;
	readonly linkedAccountsPorts: LinkedAccountsPorts;
	readonly onPasskeysChanged?: (passkeys: readonly PasskeyListItem[]) => void;
	readonly refreshVersion?: number;
}): React.ReactElement {
	const [passkeys, setPasskeys] = React.useState<readonly PasskeyListItem[]>([]);
	const [passkeysLoading, setPasskeysLoading] = React.useState(true);
	const [passkeyListError, setPasskeyListError] = React.useState<string | null>(null);
	const [passkeyBusy, setPasskeyBusy] = React.useState(false);
	const [passkeyError, setPasskeyError] = React.useState<string | null>(null);
	const [totpStatus, setTotpStatus] = React.useState<TotpStatus>('loading');
	const [factorModal, setFactorModal] = React.useState<FactorModalState>({ kind: 'none' });
	const [factorStatus, setFactorStatus] = React.useState<string | null>(null);
	const [factorNeedsOwnerReadyFallback, setFactorNeedsOwnerReadyFallback] = React.useState(false);
	const [stepUpShown, setStepUpShown] = React.useState(false);
	const session = React.useContext(SessionContext);
	const [signOutBusy, setSignOutBusy] = React.useState(false);
	const [signOutError, setSignOutError] = React.useState<string | null>(null);
	const pendingConfirmations = React.useRef<((confirmed: boolean) => void)[]>([]);
	const mounted = React.useRef(true);

	const verifySecondFactor = props.linkedAccountsPorts.verifySecondFactor;
	const confirmPasskey = props.linkedAccountsPorts.confirmPasskey;
	const requestFetch = props.linkedAccountsPorts.fetch;

	const confirmSecondFactor = React.useCallback((): Promise<boolean> => {
		if (verifySecondFactor === undefined) return Promise.resolve(false);
		return new Promise<boolean>((resolve): void => {
			pendingConfirmations.current.push(resolve);
			setStepUpShown(true);
		});
	}, [verifySecondFactor]);

	function finishConfirmation(confirmed: boolean): void {
		const toSettle = pendingConfirmations.current.splice(0);
		setStepUpShown(false);
		for (const resolve of toSettle) resolve(confirmed);
	}

	const onPasskeysChanged = props.onPasskeysChanged;
	const reloadPasskeys = React.useCallback(async (): Promise<void> => {
		setPasskeysLoading(true);
		setPasskeyListError(null);
		try {
			const items = await props.passkeyPorts.list();
			if (!mounted.current) return;
			setPasskeys(items);
			onPasskeysChanged?.(items);
			setPasskeyListError(null);
			setPasskeysLoading(false);
		} catch {
			if (!mounted.current) return;
			setPasskeysLoading(false);
			setPasskeyListError('Passkeys are unavailable.');
		}
	}, [onPasskeysChanged, props.passkeyPorts]);

	React.useEffect(() => {
		mounted.current = true;
		const waiting = pendingConfirmations.current;
		let active = true;
		void props.passkeyPorts.list().then(
			(items): void => {
				if (!active) return;
				setPasskeys(items);
				onPasskeysChanged?.(items);
				setPasskeyListError(null);
				setPasskeysLoading(false);
			},
			(): void => {
				if (!active) return;
				setPasskeysLoading(false);
				setPasskeyListError('Passkeys are unavailable.');
			},
		);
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
			.then((nextStatus): void => {
				if (active) setTotpStatus(nextStatus);
			});
		return (): void => {
			active = false;
			mounted.current = false;
			for (const resolve of waiting.splice(0)) resolve(false);
		};
	}, [onPasskeysChanged, props.passkeyPorts, requestFetch]);

	const refreshVersion = props.refreshVersion;
	React.useEffect(() => {
		if (refreshVersion === undefined || refreshVersion <= 0) {
			return;
		}
		let active = true;
		void props.passkeyPorts.list().then(
			(items): void => {
				if (!active) return;
				setPasskeys(items);
				onPasskeysChanged?.(items);
				setPasskeyListError(null);
				setPasskeysLoading(false);
			},
			(): void => {
				if (!active) return;
				setPasskeysLoading(false);
				setPasskeyListError('Passkeys are unavailable.');
			},
		);
		return (): void => {
			active = false;
		};
	}, [onPasskeysChanged, props.passkeyPorts, refreshVersion]);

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

	async function handleStartReplacementTotp(): Promise<void> {
		setFactorStatus(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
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
				setFactorStatus('Authenticator setup is unavailable.');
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
			if (mounted.current) setFactorStatus('Authenticator setup is unavailable.');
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
			if (mounted.current) setFactorStatus('Authenticator removal is unavailable.');
		}
	}

	async function handleRegenerateCodes(): Promise<void> {
		setFactorStatus(null);
		setFactorNeedsOwnerReadyFallback(false);
		try {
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
				setFactorStatus('Recovery codes unavailable.');
				return;
			}
			setFactorModal({ kind: 'recovery-codes', codes: parsed.data.backupCodes });
		} catch {
			if (mounted.current) setFactorStatus('Recovery codes unavailable.');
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
		);
	}

	if (factorModal.kind === 'recovery-codes') {
		return (
			<RecoveryCodesView
				codes={factorModal.codes}
				onContinue={(): void => {
					setFactorModal({ kind: 'none' });
				}}
				onCopy={(): void => {
					toast.success('Recovery codes copied');
				}}
			/>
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
