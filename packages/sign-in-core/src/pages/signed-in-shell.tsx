/** @jsxImportSource react */
import { Button } from '@agent-collaboration/tool-access-ui/ui/button';
import { Separator } from '@agent-collaboration/tool-access-ui/ui/separator';
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarTrigger,
} from '@agent-collaboration/tool-access-ui/ui/sidebar';
import { ChevronDown, Laptop, Layers, ShieldCheck, UsersRound } from 'lucide-react';
import type * as React from 'react';

import {
	signedInNavigationRoutes,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';

function shellHeading(page: SignedInNavigationState['page']): string {
	switch (page) {
		case '/device':
			return 'Approve a machine login';
		case '/organization-admin':
			return 'Organizations & Workspaces';
		case '/me':
			return 'Me';
		case '/people':
			return 'People';
		default:
			return page satisfies never;
	}
}

export function SignedInShell(props: {
	readonly state: SignedInNavigationState;
	readonly switcher: React.ReactNode;
	readonly children: React.ReactNode;
}): React.ReactElement {
	const { page, destinations } = props.state;
	const headerLinkClass = (active: boolean): string =>
		active
			? 'rounded-md bg-accent px-2.5 py-1 text-sm font-medium text-foreground'
			: 'rounded-md px-2.5 py-1 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/45 hover:text-foreground';

	return (
		<SidebarProvider className="flex-col bg-background [--sidebar-width:16rem] [--sidebar-width-icon:3rem]">
			<header className="sticky top-0 z-20 flex h-13 shrink-0 items-center gap-3 border-b border-border-subtle bg-rail px-4">
				<SidebarTrigger aria-label="Toggle navigation" />
				<Separator orientation="vertical" className="max-h-4 bg-border-subtle" />
				<span className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
					<span
						aria-hidden="true"
						className="sb-brand-mark grid size-5 place-items-center rounded text-xs font-extrabold text-primary-foreground"
					>
						S
					</span>
					<span>Switchboard</span>
				</span>
				<nav
					aria-label="Workspace navigation"
					className="hidden items-center gap-1 pl-2 text-sm md:flex"
				>
					{props.state.showOrganizationAdmin && (
						<a
							href="/organization-admin"
							aria-current={page === '/organization-admin' ? 'page' : undefined}
							className={headerLinkClass(page === '/organization-admin')}
						>
							Organizations &amp; Workspaces
						</a>
					)}
					{props.state.showMachines === true && (
						<a
							href="/device"
							aria-current={page === '/device' ? 'page' : undefined}
							className={headerLinkClass(page === '/device')}
						>
							Approve Device
						</a>
					)}
					{destinations.includes('/me') && (
						<a
							href="/me"
							aria-current={page === '/me' ? 'page' : undefined}
							className={headerLinkClass(page === '/me')}
						>
							Account &amp; Security
						</a>
					)}
				</nav>
				<div className="ml-auto min-w-0">{props.switcher}</div>
			</header>
			<div className="flex min-w-0 flex-1 bg-background">
				<Sidebar className="top-13 h-[calc(100svh-3.25rem)] border-r border-border-subtle bg-rail">
					<SidebarContent className="bg-rail px-1.5 py-2">
						<SidebarGroup>
							<SidebarGroupLabel className="text-xs font-semibold uppercase tracking-wider text-faint-foreground">
								Account
							</SidebarGroupLabel>
							<nav aria-label="Signed-in navigation">
								<SidebarMenu>
									{signedInNavigationRoutes
										.filter((route) => destinations.includes(route.path))
										.map((route) => (
											<SidebarMenuItem key={route.path}>
												<SidebarMenuButton
													render={<a href={route.path} />}
													aria-current={page === route.path ? 'page' : undefined}
													isActive={page === route.path}
												>
													{route.path === '/me' ? (
														<ShieldCheck aria-hidden="true" />
													) : (
														<UsersRound aria-hidden="true" />
													)}
													<span>{route.label}</span>
												</SidebarMenuButton>
											</SidebarMenuItem>
										))}
								</SidebarMenu>
							</nav>
						</SidebarGroup>
						{props.state.showOrganizationAdmin && (
							<SidebarGroup>
								<SidebarGroupLabel className="text-xs font-semibold uppercase tracking-wider text-faint-foreground">
									Organization
								</SidebarGroupLabel>
								<SidebarMenu>
									<SidebarMenuItem>
										<SidebarMenuButton
											render={<a href="/organization-admin" />}
											aria-current={page === '/organization-admin' ? 'page' : undefined}
											isActive={page === '/organization-admin'}
										>
											<Layers aria-hidden="true" />
											<span>Organizations &amp; Workspaces</span>
										</SidebarMenuButton>
									</SidebarMenuItem>
								</SidebarMenu>
							</SidebarGroup>
						)}
						{props.state.showMachines === true && (
							<SidebarGroup>
								<SidebarGroupLabel className="text-xs font-semibold uppercase tracking-wider text-faint-foreground">
									Machines
								</SidebarGroupLabel>
								<SidebarMenu>
									<SidebarMenuItem>
										<SidebarMenuButton
											render={<a href="/device" />}
											aria-current={page === '/device' ? 'page' : undefined}
											isActive={page === '/device'}
										>
											<Laptop aria-hidden="true" />
											<span>Approve a login</span>
										</SidebarMenuButton>
									</SidebarMenuItem>
								</SidebarMenu>
							</SidebarGroup>
						)}
					</SidebarContent>
				</Sidebar>
				<SidebarInset className="min-w-0 bg-background">
					<div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-5 py-6 sm:px-7">
						<h1 className="text-xl font-semibold tracking-tight text-foreground">
							{shellHeading(page)}
						</h1>
						{props.children}
					</div>
				</SidebarInset>
			</div>
		</SidebarProvider>
	);
}

export function organizationSwitcherButton(
	organizationName: string,
	disabled = false,
): React.ReactElement {
	return (
		<Button
			variant="outline"
			type="button"
			disabled={disabled}
			className="max-w-52 border-border-subtle bg-card/60 text-foreground hover:bg-accent"
		>
			<span className="truncate">{organizationName}</span>
			<ChevronDown aria-hidden="true" className="text-faint-foreground" />
		</Button>
	);
}
