import { cn } from 'cn';
import { PlusIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';

export interface PasskeyListItem {
	readonly id: string;
	readonly name: string;
	readonly created: string;
	readonly lastUsed: string;
}

export interface SecurityPanelProps {
	readonly isPhone?: boolean;
	readonly passkeys: readonly PasskeyListItem[];
	readonly totpEnabled?: boolean;
	readonly recoveryCodesRemaining?: number;
	readonly onAddPasskey: () => void;
	readonly onRemovePasskey: (passkey: PasskeyListItem) => void;
	readonly onSetupTotp: () => void;
	readonly onRegenerateRecoveryCodes: () => void;
}

export function SecurityPanel(props: SecurityPanelProps): ReactElement {
	const isPhone = props.isPhone === true;
	const remainingCodes = props.recoveryCodesRemaining ?? 10;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-xl font-semibold tracking-tight text-foreground">Security</h2>
				<Button type="button" onClick={props.onAddPasskey}>
					<PlusIcon className="size-4" />
					<span>Add Passkey</span>
				</Button>
			</div>

			<Card padding="md">
				<div className="flex flex-col gap-3">
					<div>
						<h3 className="text-sm font-semibold text-foreground">
							Passkeys ({props.passkeys.length})
						</h3>
						<p className="text-xs text-faint-foreground">
							Sign in and verify machine actions with 1Password or Touch ID.
						</p>
					</div>
					{props.passkeys.length === 0 ? (
						<div className="rounded-lg border border-border-subtle bg-input px-4 py-3 text-xs text-muted-foreground">
							No passkeys added yet. Add one with 1Password or Touch ID for instant sign-in.
						</div>
					) : (
						<div className="divide-y divide-border-subtle">
							{props.passkeys.map((passkey) => (
								<div
									key={passkey.id}
									className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-0"
								>
									<div className="min-w-0">
										<div className="truncate text-sm font-medium text-foreground">
											{passkey.name}
										</div>
										<div className="text-xs text-faint-foreground">
											{passkey.created} · {passkey.lastUsed}
										</div>
									</div>
									<Button
										type="button"
										variant="destructive"
										size="sm"
										onClick={(): void => {
											props.onRemovePasskey(passkey);
										}}
									>
										Remove
									</Button>
								</div>
							))}
						</div>
					)}
				</div>
			</Card>

			<div className={cn('grid gap-4', isPhone ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2')}>
				<Card padding="md">
					<div className="flex flex-col gap-3">
						<div className="flex items-center justify-between">
							<h3 className="text-sm font-semibold text-foreground">Authenticator App</h3>
							<Badge variant={props.totpEnabled === true ? 'positive' : 'neutral'}>
								{props.totpEnabled === true ? 'Enabled' : 'Optional'}
							</Badge>
						</div>
						<p className="text-sm text-muted-foreground">
							Add a TOTP authenticator app as an additional verification method.
						</p>
						<div>
							<Button type="button" variant="secondary" size="sm" onClick={props.onSetupTotp}>
								{props.totpEnabled === true ? 'Manage app' : 'Set up app'}
							</Button>
						</div>
					</div>
				</Card>

				<Card padding="md">
					<div className="flex flex-col gap-3">
						<div className="flex items-center justify-between">
							<h3 className="text-sm font-semibold text-foreground">Recovery Codes</h3>
							<Badge variant="positive">{remainingCodes} remaining</Badge>
						</div>
						<p className="text-sm text-muted-foreground">
							One-time backup codes if you lose access to your devices.
						</p>
						<div>
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={props.onRegenerateRecoveryCodes}
							>
								Regenerate codes
							</Button>
						</div>
					</div>
				</Card>
			</div>
		</div>
	);
}
