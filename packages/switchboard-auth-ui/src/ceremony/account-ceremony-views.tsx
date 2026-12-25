import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button, buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { RefreshCwIcon, ShieldCheckIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

export interface OwnerReadyDestination {
	readonly href: string;
	readonly label: string;
	readonly primary?: boolean;
}

export interface OwnerReadyViewProps {
	readonly isPhone?: boolean;
	readonly noOrganization?: boolean;
	readonly destinations?: readonly OwnerReadyDestination[];
	readonly organizationSlot?: ReactNode;
	readonly setupSlot?: ReactNode;
}

export function OwnerReadyView(props: OwnerReadyViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const destinations = props.destinations ?? [];
	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="owner-ready" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title="Your account"
					description={
						props.noOrganization === true
							? 'You do not belong to an organization.'
							: "You're signed in."
					}
				/>
				<div className="mt-7 flex flex-col gap-4">
					{destinations.length > 0 ? (
						<nav aria-label="Account destinations" className="flex flex-col gap-2.5">
							{destinations.map((destination) => (
								<div key={destination.href} className="flex flex-col">
									<a
										href={destination.href}
										className={buttonVariants({
											variant: destination.primary === true ? 'default' : 'secondary',
											size: destination.primary === true ? (isPhone ? 'xl' : 'lg') : 'default',
										})}
									>
										{destination.label}
									</a>
								</div>
							))}
						</nav>
					) : null}
					{props.organizationSlot}
					{props.setupSlot}
				</div>
			</div>
		</CeremonyFrame>
	);
}

export interface FleetSetupRetryViewProps {
	readonly organizationId: string;
	readonly message: string;
	readonly ready: boolean;
	readonly retrying?: boolean;
	readonly onRetry: () => void;
}

export function FleetSetupRetryView(props: FleetSetupRetryViewProps): ReactElement {
	return (
		<Card padding="md" data-sb-view="fleet-setup-retry" data-organization-id={props.organizationId}>
			<div className="flex flex-col gap-3">
				<div className="flex flex-col gap-1">
					<h2 className="text-sm font-semibold text-foreground">Fleet setup</h2>
					<p id="organization-setup-state" className="text-xs text-muted-foreground">
						{props.message}
					</p>
				</div>
				{!props.ready ? (
					<div className="flex flex-col">
						<Button
							type="button"
							id="retry-organization-provisioning"
							variant="secondary"
							disabled={props.retrying === true}
							onClick={props.onRetry}
						>
							<RefreshCwIcon className="size-4" aria-hidden="true" />
							<span>Try again</span>
						</Button>
					</div>
				) : null}
			</div>
		</Card>
	);
}

export interface FactorRefusalViewProps {
	readonly isPhone?: boolean;
	readonly reason: 'limited' | 'refused';
	readonly ownerReadyLocation: string;
	readonly fleetContinuation?: boolean;
}

export function FactorRefusalView(props: FactorRefusalViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const isLimited = props.reason === 'limited';
	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="factor-refusal" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title={isLimited ? 'Too many attempts' : 'Confirmation is needed'}
					description={
						isLimited
							? 'Please wait before trying again.'
							: 'A recent security confirmation is required before continuing.'
					}
				/>
				<div className="mt-6 flex flex-col gap-5">
					{props.fleetContinuation === true ? (
						<p className="text-xs text-muted-foreground" data-fleet-cli-continuation="">
							You’re signing in to the codex-router CLI. It can use your Fleet permissions for the
							selected organization, including managing workspaces and answering approvals as the
							owner.
						</p>
					) : null}
					<Alert role="alert" variant="destructive">
						<AlertDescription>
							{isLimited
								? 'Wait a minute before trying again.'
								: 'The change was refused. Confirm with your current app, passkey or a recovery code, then try again.'}
						</AlertDescription>
					</Alert>
					<div className="flex flex-col">
						<a
							href={props.ownerReadyLocation}
							className={buttonVariants({ size: isPhone ? 'xl' : 'lg' })}
						>
							Back to your sign-in
						</a>
					</div>
				</div>
			</div>
		</CeremonyFrame>
	);
}

export interface DeviceSignInViewProps {
	readonly isPhone?: boolean;
	readonly purpose: 'machine-login' | 'enter-code';
	readonly signInLocation: string;
}

export function DeviceSignInView(props: DeviceSignInViewProps): ReactElement {
	const isPhone = props.isPhone === true;
	const machineLogin = props.purpose === 'machine-login';
	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="device-sign-in" className="flex flex-1 flex-col">
				<CeremonyHeader
					icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
					title={machineLogin ? 'Approve a machine login' : 'Approve a sign-in'}
					description={
						machineLogin
							? 'Sign in to Switchboard before reviewing or approving this machine.'
							: 'Sign in to Switchboard first and finish every step until you see Approvals. Then open this page again and type the code from your terminal.'
					}
				/>
				<div className="mt-7 flex flex-col">
					<a
						href={props.signInLocation}
						className={buttonVariants({ size: isPhone ? 'xl' : 'lg' })}
					>
						{machineLogin ? 'Sign in to approve this machine' : 'Sign in'}
					</a>
				</div>
			</div>
		</CeremonyFrame>
	);
}

export interface DeviceApprovalFrameProps {
	readonly isPhone?: boolean;
	readonly backHref?: string;
	readonly backLabel?: string;
	readonly children: ReactNode;
}

export function DeviceApprovalFrame(props: DeviceApprovalFrameProps): ReactElement {
	const isPhone = props.isPhone === true;
	return (
		<CeremonyFrame wide isPhone={isPhone}>
			<BrandMark />
			<div className="mt-6 flex flex-1 flex-col gap-5">
				{props.children}
				<div className="flex justify-center pt-1">
					<a
						href={props.backHref ?? '/approvals'}
						className="text-xs text-muted-foreground hover:text-foreground"
					>
						{props.backLabel ?? 'Back to Approvals'}
					</a>
				</div>
			</div>
		</CeremonyFrame>
	);
}
