import { cn } from 'cn';
import { ChevronDownIcon, FolderIcon, PlusIcon, TerminalIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { formatOptionLifetime, type OptionEffect } from '../approvals/approval-schema';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import type { PrototypeState } from './prototype-state';

export interface ApprovalsInboxViewProps {
	readonly state: PrototypeState;
	readonly isPhone: boolean;
	readonly onConnectMac: () => void;
	readonly onOpenCreateWorkspaceSheet: () => void;
	readonly onOpenFactorSetup: (tab: 'passkey' | 'totp') => void;
	readonly onSelectApprovalOption: (
		requestId: string,
		optionId: number,
		effect: OptionEffect,
	) => void;
	readonly onDecideUnprovenCall: (requestId: string, decision: 'allow' | 'decline') => void;
	readonly onSelectDeviceWorkspace: (workspaceId: string) => void;
	readonly onDecideDevice: (decision: 'approved' | 'denied') => void;
}

export function ApprovalsInboxView(props: ApprovalsInboxViewProps): ReactElement {
	const { state, isPhone } = props;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-semibold tracking-tight text-foreground">Approvals</h2>
				<Button type="button" variant="secondary" size="sm" onClick={props.onConnectMac}>
					<PlusIcon className="size-3.5" />
					<span>Connect a Mac</span>
				</Button>
			</div>

			{state.inboxMode === 'empty' ? (
				<Card className="items-center gap-2 p-7 text-center">
					<Badge variant="positive" dot>
						All clear
					</Badge>
					<h3 className="mt-1 text-base font-semibold text-foreground">
						Nothing waiting for your approval
					</h3>
					<p className="max-w-md text-sm text-muted-foreground">
						Machine login requests and agent permissions appear here in real time across your
						devices.
					</p>
					<div
						className={cn(
							'mt-3 grid w-full max-w-2xl gap-3 text-left',
							isPhone ? 'grid-cols-1' : 'grid-cols-3',
						)}
					>
						<button
							type="button"
							onClick={props.onOpenCreateWorkspaceSheet}
							className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
						>
							<div className="text-sm font-semibold text-foreground">Create workspace</div>
							<div className="mt-0.5 text-xs text-faint-foreground">
								Organize machines &amp; approvals
							</div>
						</button>
						<button
							type="button"
							onClick={props.onConnectMac}
							className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
						>
							<div className="text-sm font-semibold text-foreground">Connect a Mac</div>
							<div className="mt-0.5 text-xs text-faint-foreground">Enroll your first router</div>
						</button>
						<button
							type="button"
							onClick={(): void => {
								props.onOpenFactorSetup('passkey');
							}}
							className="rounded-lg border border-border-subtle bg-input p-3.5 text-left transition-colors hover:border-border"
						>
							<div className="text-sm font-semibold text-foreground">Add a Passkey</div>
							<div className="mt-0.5 text-xs text-faint-foreground">
								Enable 1Password or Touch ID
							</div>
						</button>
					</div>
				</Card>
			) : (
				<>
					{state.approvalRequests.map((req) => {
						if (req.kind === 'providerApproval') {
							const statusVariant =
								req.status === 'waiting'
									? 'warning'
									: req.status === 'decided'
										? 'positive'
										: 'destructive';
							const statusText =
								req.status === 'waiting'
									? 'Waiting'
									: req.status === 'decided'
										? 'Allowed'
										: req.status === 'aborted'
											? 'Aborted'
											: 'Declined';
							return (
								<Card key={req.requestId} className="gap-3.5 border-border p-5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="flex flex-wrap items-center gap-1.5">
											<Badge variant={statusVariant} dot>
												{statusText}
											</Badge>
											<Badge variant="neutral" className="font-mono">
												{req.workspace}
											</Badge>
											<Badge variant="neutral" className="font-mono">
												{req.machineId}
											</Badge>
										</div>
										<span className="font-mono text-xs text-faint-foreground">
											{req.expiresLabel}
										</span>
									</div>

									<div className="flex flex-col gap-1.5">
										<div className="text-base font-semibold tracking-tight text-foreground">
											{req.offer.title}
										</div>
										{req.offer.description !== undefined ? (
											<p className="text-sm text-muted-foreground">{req.offer.description}</p>
										) : null}
									</div>

									{req.offer.subject !== undefined ? (
										<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
											<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
												<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
													<TerminalIcon className="size-3.5" />
													<span>Command</span>
												</span>
												<span className="min-w-0 truncate text-right font-mono text-foreground">
													{req.offer.subject}
												</span>
											</div>
										</div>
									) : null}

									{(() => {
										const allowOptions = req.offer.options.filter(
											(option) => option.effect === 'allow',
										);
										const primaryAllow = allowOptions[0];
										const extraAllows = allowOptions.slice(1);
										const declineOption = req.offer.options.find(
											(option) => option.effect === 'decline',
										);
										const abortOption = req.offer.options.find(
											(option) => option.effect === 'abort',
										);
										return (
											<div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
												<div className="flex items-center gap-2">
													{abortOption !== undefined ? (
														<Button
															type="button"
															size="sm"
															variant="ghost"
															className="text-destructive hover:bg-destructive-tint hover:text-destructive"
															disabled={req.status !== 'waiting'}
															onClick={(): void => {
																props.onSelectApprovalOption(
																	req.requestId,
																	abortOption.id,
																	abortOption.effect,
																);
															}}
														>
															{req.chosenOptionId === abortOption.id
																? `✓ ${abortOption.label}`
																: abortOption.label}
														</Button>
													) : null}
												</div>

												<div className="flex items-center gap-2">
													{declineOption !== undefined ? (
														<Button
															type="button"
															size="sm"
															variant="destructive"
															disabled={req.status !== 'waiting'}
															onClick={(): void => {
																props.onSelectApprovalOption(
																	req.requestId,
																	declineOption.id,
																	declineOption.effect,
																);
															}}
														>
															{req.chosenOptionId === declineOption.id
																? `✓ ${declineOption.label}`
																: declineOption.label}
														</Button>
													) : null}

													{primaryAllow !== undefined ? (
														<div className="inline-flex items-center">
															<Button
																type="button"
																size="sm"
																variant="positive"
																className={
																	extraAllows.length > 0 ? 'rounded-r-none border-r-0' : ''
																}
																disabled={req.status !== 'waiting'}
																onClick={(): void => {
																	props.onSelectApprovalOption(
																		req.requestId,
																		primaryAllow.id,
																		primaryAllow.effect,
																	);
																}}
															>
																{req.chosenOptionId === primaryAllow.id
																	? `✓ ${primaryAllow.label}`
																	: primaryAllow.label}
															</Button>
															{extraAllows.length > 0 ? (
																<DropdownMenu>
																	<DropdownMenuTrigger
																		disabled={req.status !== 'waiting'}
																		aria-label="More allow scopes"
																		className="inline-flex h-7 cursor-pointer items-center justify-center rounded-r-md border border-positive-border bg-positive-tint px-1.5 text-positive transition-colors outline-none hover:bg-positive/20 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
																	>
																		<ChevronDownIcon className="size-3.5" />
																	</DropdownMenuTrigger>
																	<DropdownMenuContent
																		side="bottom"
																		align="end"
																		className="min-w-60"
																	>
																		{extraAllows.map((option) => {
																			const lifetime = formatOptionLifetime(option.lasts);
																			return (
																				<DropdownMenuItem
																					key={option.id}
																					className="flex flex-col items-start gap-0.5 py-2"
																					onClick={(): void => {
																						props.onSelectApprovalOption(
																							req.requestId,
																							option.id,
																							option.effect,
																						);
																					}}
																				>
																					<div className="flex w-full items-center justify-between gap-2">
																						<span className="font-medium text-foreground">
																							{option.label}
																						</span>
																						{lifetime.persistent ? (
																							<Badge variant="accent">Persistent</Badge>
																						) : lifetime.unverified ? (
																							<Badge variant="warning">Not verified</Badge>
																						) : null}
																					</div>
																					<span className="text-xs text-faint-foreground">
																						{lifetime.text}
																					</span>
																				</DropdownMenuItem>
																			);
																		})}
																	</DropdownMenuContent>
																</DropdownMenu>
															) : null}
														</div>
													) : null}
												</div>
											</div>
										);
									})()}
								</Card>
							);
						}

						if (req.kind === 'unprovenCall') {
							const op = req.offer.operation;
							const statusVariant =
								req.status === 'waiting'
									? 'warning'
									: req.status === 'decided'
										? 'positive'
										: 'destructive';
							return (
								<Card key={req.requestId} className="gap-4 border-border p-6">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="flex flex-wrap items-center gap-2">
											<Badge variant={statusVariant} dot>
												{req.status === 'waiting'
													? 'Unproven Call'
													: req.decision === 'allow'
														? 'Allowed'
														: 'Declined'}
											</Badge>
											<Badge variant="neutral" className="font-mono">
												{req.workspace}
											</Badge>
											<Badge variant="neutral" className="font-mono">
												{req.machineId}
											</Badge>
										</div>
										<span className="font-mono text-xs text-faint-foreground">{req.requestId}</span>
									</div>

									<div className="flex flex-col gap-1.5">
										<div className="text-base font-semibold tracking-tight text-foreground">
											{op.kind === 'startSession'
												? `Start ${op.agentProgram} session`
												: 'End session'}
										</div>
										<p className="text-sm text-muted-foreground">
											Held on your Mac until you allow or decline this request.
										</p>
									</div>

									{op.kind === 'startSession' ? (
										<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
											<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
												<span className="flex shrink-0 items-center gap-2 text-faint-foreground">
													<FolderIcon className="size-3.5" />
													<span>Folder</span>
												</span>
												<span className="min-w-0 truncate text-right font-mono text-foreground">
													{op.workingFolder}
												</span>
											</div>
											<div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
												<span className="shrink-0 text-faint-foreground">Mode</span>
												<span className="font-mono text-foreground">{op.mode}</span>
											</div>
										</div>
									) : null}

									<div className="flex items-center justify-between gap-2">
										<span className="text-xs text-faint-foreground">
											{req.expiresLabel} · This request only
										</span>
										<div className="flex items-center gap-2">
											<Button
												type="button"
												size="sm"
												variant="destructive"
												disabled={req.status !== 'waiting'}
												onClick={(): void => {
													props.onDecideUnprovenCall(req.requestId, 'decline');
												}}
											>
												Decline
											</Button>
											<Button
												type="button"
												size="sm"
												variant="positive"
												disabled={req.status !== 'waiting'}
												onClick={(): void => {
													props.onDecideUnprovenCall(req.requestId, 'allow');
												}}
											>
												Allow
											</Button>
										</div>
									</div>
								</Card>
							);
						}

						return null;
					})}

					<Card className="gap-4 border-border p-6">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex flex-wrap items-center gap-2">
								<Badge
									variant={
										state.deviceApproval.status === 'waiting'
											? 'accent'
											: state.deviceApproval.status === 'approved'
												? 'positive'
												: 'destructive'
									}
									dot
								>
									{state.deviceApproval.status === 'waiting'
										? 'Machine Login'
										: state.deviceApproval.status}
								</Badge>
								<Badge variant="neutral" className="font-mono">
									{state.deviceApproval.machineLabel}
								</Badge>
							</div>
							<span className="text-xs text-faint-foreground">Verify code matches terminal</span>
						</div>

						<div className="rounded-lg border border-border bg-input py-4 text-center font-mono text-2xl font-bold tracking-widest text-foreground tabular-nums">
							{state.deviceApproval.userCode}
						</div>

						<div className="flex flex-col gap-2">
							<span className="text-xs font-medium text-muted-foreground">Workspace</span>
							{state.workspaces.map((ws) => (
								<label
									key={ws.id}
									className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border-subtle bg-input px-3.5 py-2.5 hover:border-border"
								>
									<div>
										<div className="text-sm font-medium text-foreground">{ws.name}</div>
										<div className="text-xs text-faint-foreground">{ws.description}</div>
									</div>
									<input
										type="radio"
										name="device-workspace"
										checked={state.deviceApproval.selectedWorkspaceId === ws.id}
										disabled={state.deviceApproval.status !== 'waiting'}
										onChange={(): void => {
											props.onSelectDeviceWorkspace(ws.id);
										}}
									/>
								</label>
							))}
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
							<span className="text-xs text-faint-foreground">
								{state.hasFactor ? 'Passkey verified' : '2FA required on approve'}
							</span>
							<div className="flex items-center gap-2">
								<Button
									type="button"
									size="sm"
									variant="destructive"
									disabled={state.deviceApproval.status !== 'waiting'}
									onClick={(): void => {
										props.onDecideDevice('denied');
									}}
								>
									Deny
								</Button>
								<Button
									type="button"
									size="sm"
									disabled={state.deviceApproval.status !== 'waiting'}
									onClick={(): void => {
										if (!state.hasFactor) {
											props.onOpenFactorSetup('passkey');
											return;
										}
										props.onDecideDevice('approved');
									}}
								>
									Approve login
								</Button>
							</div>
						</div>
					</Card>
				</>
			)}
		</div>
	);
}
