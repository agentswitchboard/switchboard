import { cn } from 'cn';
import { PlusIcon } from 'lucide-react';
import type { ReactElement } from 'react';
import { toast } from 'sonner';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import type { PasskeyFixture, PrototypeState } from './prototype-state';

export function WorkspacesSectionView(props: {
	readonly state: PrototypeState;
	readonly onOpenCreateWorkspaceSheet: () => void;
}): ReactElement {
	const { state } = props;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-semibold tracking-tight text-foreground">Workspaces</h2>
				<Button type="button" onClick={props.onOpenCreateWorkspaceSheet}>
					<PlusIcon className="size-4" />
					<span>New workspace</span>
				</Button>
			</div>

			<Card className="overflow-hidden p-0">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Active Workspaces ({state.workspaces.length})
				</div>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Description</TableHead>
							<TableHead>Status</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{state.workspaces.map((ws) => (
							<TableRow key={ws.id}>
								<TableCell className="font-semibold">{ws.name}</TableCell>
								<TableCell className="text-muted-foreground">{ws.description}</TableCell>
								<TableCell>
									<Badge variant="positive" dot>
										{ws.status}
									</Badge>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>

			<Card className="overflow-hidden p-0">
				<div className="border-b border-border-subtle px-4 py-3 text-sm font-semibold text-foreground">
					Recent Changes
				</div>
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>When</TableHead>
							<TableHead>Actor</TableHead>
							<TableHead>Change</TableHead>
							<TableHead>Target</TableHead>
							<TableHead>ID</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{state.audit.map((row) => (
							<TableRow key={row.id}>
								<TableCell className="text-faint-foreground">{row.when}</TableCell>
								<TableCell>{row.actor}</TableCell>
								<TableCell className="font-medium">{row.change}</TableCell>
								<TableCell className="text-muted-foreground">{row.target}</TableCell>
								<TableCell className="font-mono text-xs text-faint-foreground tabular-nums">
									{row.id}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>
		</div>
	);
}

export function PeopleSectionView(props: { readonly passkeyCount: number }): ReactElement {
	return (
		<div className="flex flex-col gap-4">
			<h2 className="text-base font-semibold tracking-tight text-foreground">People</h2>
			<Card className="overflow-hidden p-0">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Person</TableHead>
							<TableHead>Role</TableHead>
							<TableHead>Status</TableHead>
							<TableHead>Security</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						<TableRow>
							<TableCell>
								<div className="font-semibold text-foreground">Shravan</div>
								<div className="font-mono text-xs text-faint-foreground">
									shravan@agentswitchboard.dev
								</div>
							</TableCell>
							<TableCell>
								<Badge variant="accent">Owner</Badge>
							</TableCell>
							<TableCell>
								<Badge variant="positive" dot>
									Active
								</Badge>
							</TableCell>
							<TableCell className="text-muted-foreground">{props.passkeyCount} passkeys</TableCell>
						</TableRow>
					</TableBody>
				</Table>
			</Card>
		</div>
	);
}

export function SecuritySectionView(props: {
	readonly isPhone: boolean;
	readonly passkeys: readonly PasskeyFixture[];
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onRequestRemovePasskey: (passkey: PasskeyFixture) => void;
}): ReactElement {
	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-semibold tracking-tight text-foreground">Security</h2>
				<Button
					type="button"
					onClick={(): void => {
						props.onOpenFactorSetup('passkey');
					}}
				>
					<PlusIcon className="size-4" />
					<span>Add Passkey</span>
				</Button>
			</div>

			<Card className="gap-3 p-5">
				<div>
					<h3 className="text-sm font-semibold text-foreground">
						Passkeys ({props.passkeys.length})
					</h3>
					<p className="text-xs text-faint-foreground">
						Sign in and verify machine actions with 1Password or Touch ID.
					</p>
				</div>
				<div className="divide-y divide-border-subtle">
					{props.passkeys.map((passkey) => (
						<div
							key={passkey.id}
							className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-0"
						>
							<div>
								<div className="text-sm font-medium text-foreground">{passkey.name}</div>
								<div className="text-xs text-faint-foreground">
									{passkey.created} · {passkey.lastUsed}
								</div>
							</div>
							<Button
								type="button"
								variant="destructive"
								size="sm"
								onClick={(): void => {
									props.onRequestRemovePasskey(passkey);
								}}
							>
								Remove
							</Button>
						</div>
					))}
				</div>
			</Card>

			<div className={cn('grid gap-4', props.isPhone ? 'grid-cols-1' : 'grid-cols-2')}>
				<Card className="gap-3 p-5">
					<div className="flex items-center justify-between">
						<h3 className="text-sm font-semibold text-foreground">Authenticator App</h3>
						<Badge variant="neutral">Optional</Badge>
					</div>
					<p className="text-sm text-muted-foreground">
						Add a TOTP authenticator app as an additional verification method.
					</p>
					<div>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={(): void => {
								props.onOpenFactorSetup('totp');
							}}
						>
							Set up app
						</Button>
					</div>
				</Card>

				<Card className="gap-3 p-5">
					<div className="flex items-center justify-between">
						<h3 className="text-sm font-semibold text-foreground">Recovery Codes</h3>
						<Badge variant="positive">10 remaining</Badge>
					</div>
					<p className="text-sm text-muted-foreground">
						One-time backup codes if you lose access to your devices.
					</p>
					<div>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={(): void => {
								toast.success('Recovery codes regenerated');
							}}
						>
							Regenerate codes
						</Button>
					</div>
				</Card>
			</div>
		</div>
	);
}
