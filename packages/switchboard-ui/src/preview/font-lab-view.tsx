import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Separator } from '../ui/separator';
import type { FontPreset, PrototypeFlow } from './prototype-state';

interface FontOptionSpec {
	readonly id: FontPreset;
	readonly className: string;
	readonly name: string;
	readonly pairing: string;
	readonly origin: string;
	readonly tradeoff: string;
}

const FONT_OPTIONS: readonly FontOptionSpec[] = [
	{
		id: 'native',
		className: 'sb-font-native',
		name: 'Agent Studio Native',
		pairing: 'SF Pro Text + SF Mono',
		origin: 'Exact match to Agent Studio macOS & BridgeWeb',
		tradeoff: 'Zero font download, crispest on macOS/iOS; falls back to Segoe UI on Windows.',
	},
	{
		id: 'geist',
		className: 'sb-font-geist',
		name: 'Geist + Geist Mono',
		pairing: 'Geist Sans + Geist Mono',
		origin: 'Vercel / modern developer control plane',
		tradeoff: 'Identical rendering across Mac, Windows, Linux; clean geometric numerals & mono.',
	},
	{
		id: 'inter',
		className: 'sb-font-inter',
		name: 'Inter + JetBrains Mono',
		pairing: 'Inter + JetBrains Mono',
		origin: 'Linear / Raycast dark-tool aesthetic',
		tradeoff: 'High legibility at 12–13px table density; distinct 0/O and 1/l in JetBrains Mono.',
	},
	{
		id: 'plex',
		className: 'sb-font-plex',
		name: 'IBM Plex Sans + Mono',
		pairing: 'IBM Plex Sans + IBM Plex Mono',
		origin: 'Industrial / security console precision',
		tradeoff:
			'Most distinctive technical character; slightly wider horizontal metrics in dense tables.',
	},
];

export function FontLabView(props: {
	readonly activeFont: FontPreset;
	readonly onSelectFont: (preset: FontPreset) => void;
	readonly onPreviewInApp: (preset: FontPreset, flow: PrototypeFlow) => void;
}): ReactElement {
	return (
		<div className="flex flex-1 flex-col bg-background">
			<header className="flex h-13 items-center justify-between border-b border-border-subtle bg-rail px-6">
				<div className="flex items-center gap-2.5">
					<span className="text-sm font-semibold text-foreground">Font &amp; Typography Lab</span>
					<Badge variant="accent">Live comparison</Badge>
				</div>
				<span className="text-xs text-faint-foreground">
					All 4 pairings rendered on real Switchboard components
				</span>
			</header>

			<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-6">
				<Card emphasis="strong" padding="md">
					<div className="flex flex-col gap-2">
						<div className="text-sm font-semibold text-foreground">
							What Agent Studio uses vs. bundled webfont options
						</div>
						<p className="text-sm text-muted-foreground">
							Agent Studio (macOS SwiftUI + BridgeWeb) uses native{' '}
							<span className="font-mono text-foreground">SF Pro</span> +{' '}
							<span className="font-mono text-foreground">SF Mono</span> with zero custom webfonts.
							Compare all four pairings below on identical Switchboard sign-in, approval, device
							code, and audit rows, or click any pairing to apply it live across every prototype
							screen.
						</p>
					</div>
				</Card>

				<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
					{FONT_OPTIONS.map((option) => {
						const isActive = props.activeFont === option.id;
						return (
							<Card key={option.id} emphasis={isActive ? 'selected' : 'strong'} padding="md">
								<div className={cn(option.className, 'flex flex-col gap-4')}>
									<div className="flex items-start justify-between gap-3">
										<div>
											<div className="flex items-center gap-2">
												<h2 className="text-base font-semibold tracking-tight text-foreground">
													{option.name}
												</h2>
												{isActive ? (
													<Badge variant="positive">
														<CheckIcon className="size-3" />
														<span>Active</span>
													</Badge>
												) : null}
											</div>
											<div className="mt-0.5 font-mono text-xs text-primary-text">
												{option.pairing}
											</div>
										</div>
										<Button
											type="button"
											size="sm"
											variant={isActive ? 'secondary' : 'default'}
											onClick={(): void => {
												props.onSelectFont(option.id);
											}}
										>
											{isActive ? 'Selected' : 'Apply globally'}
										</Button>
									</div>

									<p className="text-xs text-muted-foreground">
										<strong className="text-foreground">{option.origin}.</strong> {option.tradeoff}
									</p>

									<Separator />

									{/* Identical realistic Switchboard specimen */}
									<div className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-4">
										<div className="flex items-center justify-between gap-2">
											<div className="flex items-center gap-2">
												<Badge variant="warning" dot>
													Waiting
												</Badge>
												<Badge variant="neutral" mono>
													mac-studio-01
												</Badge>
											</div>
											<span className="font-mono text-xs text-faint-foreground tabular-nums">
												apr-01a22c
											</span>
										</div>

										<div>
											<div className="text-base font-semibold tracking-tight text-foreground">
												Sign in to Switchboard · Run pnpm build &amp; deploy
											</div>
											<p className="mt-0.5 text-sm text-muted-foreground">
												Claude Code wants to run workspace verification on staging. Nothing executes
												until you approve.
											</p>
										</div>

										<div className="grid grid-cols-2 gap-2.5">
											<div className="rounded-md border border-border-subtle bg-input px-3 py-2 text-center">
												<div className="text-xs text-faint-foreground">Device code</div>
												<div className="mt-0.5 font-mono text-lg font-bold tracking-widest text-foreground tabular-nums">
													WXYZ-4829
												</div>
											</div>
											<div className="rounded-md border border-border-subtle bg-input px-3 py-2">
												<div className="text-xs text-faint-foreground">TOTP Setup Key</div>
												<div className="mt-1 font-mono text-xs font-medium text-foreground tabular-nums">
													JBSW Y3DP EHPK 3PXP
												</div>
											</div>
										</div>

										<div className="flex items-center justify-between rounded-md border border-border-subtle bg-input px-3 py-2 text-xs">
											<span className="font-medium text-foreground">Workspace created</span>
											<span className="text-muted-foreground">default-test</span>
											<span className="font-mono text-faint-foreground tabular-nums">
												01a22bff-012b
											</span>
										</div>

										<div className="flex items-center gap-2 pt-1">
											<Button
												type="button"
												size="sm"
												onClick={(): void => {
													props.onPreviewInApp(option.id, 'app');
												}}
											>
												View Approvals in this font
											</Button>
											<Button
												type="button"
												size="sm"
												variant="secondary"
												onClick={(): void => {
													props.onPreviewInApp(option.id, 'signin');
												}}
											>
												View Sign-In
											</Button>
										</div>
									</div>
								</div>
							</Card>
						);
					})}
				</div>
			</div>
		</div>
	);
}
