import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@agent-collaboration/switchboard-ui/ui/alert-dialog';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { cn } from 'cn';
import {
	CheckIcon,
	KeyRoundIcon,
	Link2Icon,
	LogOutIcon,
	PencilIcon,
	PlusIcon,
	RotateCwIcon,
	SmartphoneIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react';
import { useRef, useState, type ReactElement, type ReactNode } from 'react';

import { GitHubIcon, GoogleIcon } from '../icons/index';

export interface PasskeyListItem {
	readonly id: string;
	readonly name: string;
	readonly created: string;
	readonly lastUsed: string;
}

export type LinkableProvider = 'github' | 'google';

export type LinkedAccountRow =
	| { readonly kind: 'loading' }
	| { readonly kind: 'connected' }
	| { readonly kind: 'linkable'; readonly linking: boolean; readonly disabled: boolean }
	| { readonly kind: 'unavailable' };

export interface LinkedAccountsSectionProps {
	readonly rows: Readonly<Record<LinkableProvider, LinkedAccountRow>>;
	readonly onLink?: (provider: LinkableProvider) => void;
	readonly stepUpSlot?: ReactNode;
	readonly failureMessage?: string | null;
}

const linkableProviders = [
	{ id: 'github', name: 'GitHub', Icon: GitHubIcon },
	{ id: 'google', name: 'Google', Icon: GoogleIcon },
] as const;

function LinkedAccountRowAction(props: {
	readonly name: string;
	readonly row: LinkedAccountRow;
	readonly onLink: () => void;
}): ReactElement {
	switch (props.row.kind) {
		case 'loading':
			return (
				<span role="status" aria-label={`Checking ${props.name}`}>
					<Skeleton size="badge" />
				</span>
			);
		case 'connected':
			return (
				<Badge variant="positive" dot>
					Connected
				</Badge>
			);
		case 'unavailable':
			return <Badge variant="neutral">Unavailable</Badge>;
		case 'linkable':
			return (
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						aria-label={`Link ${props.name}`}
						disabled={props.row.disabled}
						onClick={props.onLink}
					>
						{props.row.linking ? (
							<Spinner />
						) : (
							<Link2Icon className="size-3.5" aria-hidden="true" />
						)}
						<span>Link</span>
					</Button>
					<Badge variant="neutral">Not linked</Badge>
				</div>
			);
		default:
			return props.row satisfies never;
	}
}

export function LinkedAccountsSection(props: LinkedAccountsSectionProps): ReactElement {
	return (
		<Card padding="md">
			<div className="flex flex-col gap-3">
				<div>
					<h2 className="text-sm font-semibold text-foreground">Linked accounts</h2>
					<p className="text-xs text-faint-foreground">Sign in with any provider linked here.</p>
				</div>
				<ul aria-label="Linked accounts" className="flex flex-col divide-y divide-border-subtle">
					{linkableProviders.map(({ id, name, Icon }) => (
						<li key={id} className="flex h-11 items-center justify-between gap-3">
							<span className="flex items-center gap-2.5 text-sm font-medium text-foreground">
								<Icon aria-hidden="true" className="size-4 shrink-0" />
								<span>{name}</span>
							</span>
							<LinkedAccountRowAction
								name={name}
								row={props.rows[id]}
								onLink={(): void => {
									props.onLink?.(id);
								}}
							/>
						</li>
					))}
				</ul>
				{props.stepUpSlot}
				{props.failureMessage !== undefined &&
				props.failureMessage !== null &&
				props.failureMessage.length > 0 ? (
					<Alert role="alert" variant="destructive">
						<AlertDescription>{props.failureMessage}</AlertDescription>
					</Alert>
				) : null}
			</div>
		</Card>
	);
}

export type TotpStatus = 'loading' | 'enrolled' | 'unenrolled' | 'unavailable';

export interface SecurityPanelProps {
	readonly isPhone?: boolean;
	readonly passkeys: readonly PasskeyListItem[];
	readonly passkeysLoading?: boolean;
	readonly passkeyListErrorMessage?: string | null;
	readonly passkeyBusy?: boolean;
	readonly passkeyErrorMessage?: string | null;
	readonly onRetryPasskeys?: () => void;
	readonly totpStatus?: TotpStatus;
	readonly recoveryCodesRemaining?: number;
	readonly stepUpSlot?: ReactNode;
	readonly linkedAccounts?: LinkedAccountsSectionProps;
	readonly factorActionSlot?: ReactNode;
	readonly signOutBusy?: boolean;
	readonly signOutErrorMessage?: string | null;
	readonly onAddPasskey: () => void;
	readonly onRenamePasskey?: (passkeyId: string, nextName: string) => Promise<boolean> | boolean;
	readonly onRemovePasskey: (passkey: PasskeyListItem) => void;
	readonly onSetupTotp?: () => void;
	readonly onRegenerateRecoveryCodes?: () => void;
	readonly onRemoveApp?: () => void;
	readonly onSignOut?: () => void;
}

export function SecurityPanel(props: SecurityPanelProps): ReactElement {
	const isPhone = props.isPhone === true;
	const totpStatus: TotpStatus = props.totpStatus ?? 'unenrolled';
	const passkeyRegionRef = useRef<HTMLDivElement | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draftName, setDraftName] = useState('');
	const [renameError, setRenameError] = useState<string | null>(null);
	const [savingRename, setSavingRename] = useState(false);
	const [confirmRegenerateOpen, setConfirmRegenerateOpen] = useState(false);

	const startRename = (passkey: PasskeyListItem): void => {
		setEditingId(passkey.id);
		setDraftName(passkey.name);
		setRenameError(null);
	};

	const cancelRename = (): void => {
		setEditingId(null);
		setDraftName('');
		setRenameError(null);
	};

	const submitRename = async (passkeyId: string): Promise<void> => {
		if (props.onRenamePasskey === undefined || savingRename) return;
		setSavingRename(true);
		setRenameError(null);
		try {
			const ok = await props.onRenamePasskey(passkeyId, draftName.trim());
			if (ok) {
				setEditingId(null);
				setDraftName('');
			} else {
				setRenameError(
					"That passkey change didn't complete. If it was cancelled, try again; if it needs a recent confirmation, confirm with your app first.",
				);
			}
		} catch {
			setRenameError(
				"That passkey change didn't complete. If it was cancelled, try again; if it needs a recent confirmation, confirm with your app first.",
			);
		} finally {
			setSavingRename(false);
		}
	};

	return (
		<div data-sb-view="security" className="flex flex-col gap-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h1 className="text-xl font-semibold tracking-tight text-foreground">Security</h1>
				<Button type="button" disabled={props.passkeyBusy === true} onClick={props.onAddPasskey}>
					{props.passkeyBusy === true ? (
						<Spinner />
					) : (
						<PlusIcon className="size-4" aria-hidden="true" />
					)}
					<span>Add passkey</span>
				</Button>
			</div>

			{props.stepUpSlot}

			<Card padding="md">
				<div className="flex flex-col gap-3">
					<div className="flex items-start justify-between gap-3">
						<div>
							<h2 className="text-sm font-semibold text-foreground">
								Passkeys ({props.passkeys.length})
							</h2>
							<p className="text-xs text-faint-foreground">
								Sign in and verify machine actions with 1Password or Touch ID.
							</p>
						</div>
					</div>

					{props.passkeyErrorMessage !== undefined &&
					props.passkeyErrorMessage !== null &&
					props.passkeyErrorMessage.length > 0 ? (
						<Alert role="alert" variant="destructive">
							<AlertDescription>{props.passkeyErrorMessage}</AlertDescription>
						</Alert>
					) : null}

					<div
						ref={passkeyRegionRef}
						tabIndex={-1}
						role="region"
						aria-label="Passkey list"
						className="max-h-64 min-h-14 overflow-y-auto outline-none"
					>
						<span role="status" className="sr-only">
							{props.passkeysLoading === true ? 'Loading passkeys…' : ''}
						</span>
						{props.passkeysLoading === true ? (
							<div aria-busy="true" className="flex flex-col gap-2 py-1">
								<Skeleton size="row" />
							</div>
						) : props.passkeyListErrorMessage !== undefined &&
						  props.passkeyListErrorMessage !== null &&
						  props.passkeyListErrorMessage.length > 0 ? (
							<Alert role="alert" variant="destructive">
								<div className="flex flex-1 flex-wrap items-center justify-between gap-2">
									<AlertDescription>{props.passkeyListErrorMessage}</AlertDescription>
									{props.onRetryPasskeys !== undefined ? (
										<Button
											type="button"
											variant="secondary"
											size="xs"
											onClick={(): void => {
												passkeyRegionRef.current?.focus();
												props.onRetryPasskeys?.();
											}}
										>
											<RotateCwIcon className="size-3.5" aria-hidden="true" />
											<span>Retry</span>
										</Button>
									) : null}
								</div>
							</Alert>
						) : props.passkeys.length === 0 ? (
							<div
								data-slot="empty-description"
								className="rounded-lg border border-border-subtle bg-input px-4 py-3 text-xs text-muted-foreground"
							>
								No passkeys yet.
							</div>
						) : (
							<ul className="divide-y divide-border-subtle">
								{props.passkeys.map((passkey) => {
									const isEditing = editingId === passkey.id;
									const errorId = `passkey-rename-error-${passkey.id}`;
									const passkeyMeta = [passkey.created, passkey.lastUsed]
										.filter(Boolean)
										.join(' · ');
									return (
										<li
											key={passkey.id}
											data-slot="item"
											className="flex flex-col gap-2 py-3 first:pt-1 last:pb-0"
										>
											{isEditing ? (
												<form
													data-slot="field"
													className="flex flex-col gap-2"
													onSubmit={(event): void => {
														event.preventDefault();
														void submitRename(passkey.id);
													}}
												>
													<div className="flex flex-wrap items-center gap-2">
														<Input
															aria-label="Passkey name"
															aria-describedby={renameError !== null ? errorId : undefined}
															value={draftName}
															disabled={savingRename}
															onChange={(event): void => {
																setDraftName(event.target.value);
															}}
														/>
														<div className="flex items-center gap-1.5">
															<Button type="submit" size="sm" disabled={savingRename}>
																<CheckIcon className="size-3.5" aria-hidden="true" />
																<span>Save</span>
															</Button>
															<Button
																type="button"
																variant="ghost"
																size="sm"
																disabled={savingRename}
																onClick={cancelRename}
															>
																<XIcon className="size-3.5" aria-hidden="true" />
																<span>Cancel</span>
															</Button>
														</div>
													</div>
													{renameError !== null ? (
														<p
															id={errorId}
															role="alert"
															data-slot="field-error"
															className="text-xs text-destructive"
														>
															{renameError}
														</p>
													) : null}
												</form>
											) : (
												<div className="flex items-center justify-between gap-3">
													<div className="min-w-0">
														<div className="truncate text-sm font-medium text-foreground">
															{passkey.name}
														</div>
														{passkeyMeta.length > 0 ? (
															<div className="text-xs text-faint-foreground">{passkeyMeta}</div>
														) : null}
													</div>
													<div className="flex shrink-0 items-center gap-1.5">
														{props.onRenamePasskey !== undefined ? (
															<Button
																type="button"
																variant="ghost"
																size="sm"
																disabled={props.passkeyBusy === true}
																onClick={(): void => {
																	startRename(passkey);
																}}
															>
																<PencilIcon className="size-3.5" aria-hidden="true" />
																<span>Rename</span>
															</Button>
														) : null}
														<Button
															type="button"
															variant="destructive"
															size="sm"
															disabled={props.passkeyBusy === true}
															onClick={(): void => {
																props.onRemovePasskey(passkey);
															}}
														>
															<Trash2Icon className="size-3.5" aria-hidden="true" />
															<span>Remove</span>
														</Button>
													</div>
												</div>
											)}
										</li>
									);
								})}
							</ul>
						)}
					</div>
				</div>
			</Card>

			<div className={cn('grid gap-4', isPhone ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2')}>
				<Card padding="md">
					<div className="flex flex-col gap-3">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-foreground">Authenticator App</h2>
							{totpStatus === 'loading' ? (
								<span role="status" aria-label="Checking authenticator status">
									<Skeleton size="badge" />
								</span>
							) : totpStatus === 'enrolled' ? (
								<Badge variant="positive">Enabled</Badge>
							) : totpStatus === 'unavailable' ? (
								<Badge variant="neutral">Status unavailable</Badge>
							) : (
								<Badge variant="neutral">Optional</Badge>
							)}
						</div>
						<p className="text-xs text-muted-foreground">
							{totpStatus === 'unavailable'
								? 'Authenticator status is temporarily unavailable. Refresh to try again.'
								: 'Add a TOTP authenticator app as an additional verification method.'}
						</p>
						{totpStatus === 'enrolled' || totpStatus === 'unenrolled' ? (
							<div className="flex flex-wrap gap-2">
								{totpStatus === 'enrolled' ? (
									<>
										{props.onSetupTotp !== undefined ? (
											<Button
												type="button"
												variant="secondary"
												size="sm"
												onClick={props.onSetupTotp}
											>
												<SmartphoneIcon className="size-3.5" aria-hidden="true" />
												<span>Replace app</span>
											</Button>
										) : null}
										{props.onRemoveApp !== undefined ? (
											<Button
												type="button"
												variant="destructive"
												size="sm"
												onClick={props.onRemoveApp}
											>
												<Trash2Icon className="size-3.5" aria-hidden="true" />
												<span>Remove</span>
											</Button>
										) : null}
									</>
								) : props.onSetupTotp !== undefined ? (
									<Button type="button" variant="secondary" size="sm" onClick={props.onSetupTotp}>
										<SmartphoneIcon className="size-3.5" aria-hidden="true" />
										<span>Set up app</span>
									</Button>
								) : null}
							</div>
						) : null}
					</div>
				</Card>

				<Card padding="md">
					<div className="flex flex-col gap-3">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-foreground">Recovery Codes</h2>
							{props.recoveryCodesRemaining !== undefined ? (
								<Badge variant="positive">{props.recoveryCodesRemaining} remaining</Badge>
							) : null}
						</div>
						<p className="text-xs text-muted-foreground">
							One-time backup codes if you lose access to your devices.
						</p>
						{props.onRegenerateRecoveryCodes !== undefined ? (
							<div>
								<Button
									type="button"
									variant="secondary"
									size="sm"
									onClick={(): void => {
										setConfirmRegenerateOpen(true);
									}}
								>
									<KeyRoundIcon className="size-3.5" aria-hidden="true" />
									<span>Regenerate codes</span>
								</Button>
							</div>
						) : null}
					</div>
				</Card>
			</div>

			{props.factorActionSlot !== undefined ? props.factorActionSlot : null}

			{props.linkedAccounts !== undefined ? (
				<LinkedAccountsSection {...props.linkedAccounts} />
			) : null}

			{props.onSignOut !== undefined ? (
				<Card padding="md">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div>
							<h2 className="text-sm font-semibold text-foreground">Current session</h2>
							<p className="text-xs text-faint-foreground">End this browser session.</p>
						</div>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={props.signOutBusy === true}
							onClick={props.onSignOut}
						>
							{props.signOutBusy === true ? (
								<Spinner />
							) : (
								<LogOutIcon className="size-3.5" aria-hidden="true" />
							)}
							<span>Sign out</span>
						</Button>
					</div>
					{props.signOutErrorMessage !== undefined &&
					props.signOutErrorMessage !== null &&
					props.signOutErrorMessage.length > 0 ? (
						<div className="mt-3">
							<Alert role="alert" variant="destructive">
								<AlertDescription>{props.signOutErrorMessage}</AlertDescription>
							</Alert>
						</div>
					) : null}
				</Card>
			) : null}
			{props.onRegenerateRecoveryCodes !== undefined ? (
				<AlertDialog open={confirmRegenerateOpen} onOpenChange={setConfirmRegenerateOpen}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Regenerate recovery codes?</AlertDialogTitle>
							<AlertDialogDescription>
								Your current codes will stop working once new ones are generated.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								onClick={(): void => {
									setConfirmRegenerateOpen(false);
									props.onRegenerateRecoveryCodes?.();
								}}
							>
								<RotateCwIcon aria-hidden="true" />
								<span>Regenerate</span>
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			) : null}
		</div>
	);
}
