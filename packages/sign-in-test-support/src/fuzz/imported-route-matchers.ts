import {
	matchMcpPortalMintPath,
	matchMcpSessionMintPath,
	matchPersonLinkTokenPath,
	parseApprovalsDeeplinkPath,
} from '@agent-collaboration/sign-in-core';
import { resolveSignedInNavigationTarget } from '@agent-collaboration/sign-in-core/better-auth';
import ts from 'typescript';

import {
	mcpPortalMintPath,
	mcpGrantMintPath,
	mcpSessionMintPath,
} from '#sign-in-test-support/fuzz/request-families/mcp-portal-mint';
import {
	personLinkCliMintPath,
	personLinkTuiGatewayMintPath,
	personLinkWebMintPath,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';
import { approvalsDeeplinkPath } from '#sign-in-test-support/fuzz/request-families/shell-approvals';

/**
 * A route matcher the outer predicate calls that names a path family, not literal paths: the
 * mint routes carry the organization in their path, and the D118 approval deeplink carries its
 * request ID. The scanners cannot read its body, so each one is listed here by name and declaring
 * file, with the route templates it classifies and the real function to run. A template's
 * placeholder is not itself admitted where the matcher parses the segment (a request ID must be a
 * canonical UUIDv7). Any other helper still fails the scan.
 */
interface ImportedRouteMatcher {
	readonly declaredIn: string;
	/** The classified paths the matcher admits, one placeholder per variable segment. */
	readonly templates: readonly string[];
	/** The matcher's own answer for a path. */
	readonly run: (pathname: string) => { readonly kind: string } | null;
}

export const importedRouteMatchers: Readonly<Record<string, ImportedRouteMatcher>> = {
	matchMcpPortalMintPath: {
		declaredIn: 'packages/sign-in-core/src/contracts/mcp-portal-mint.ts',
		templates: [mcpPortalMintPath, mcpGrantMintPath, mcpSessionMintPath],
		run: matchMcpPortalMintPath,
	},
	matchMcpSessionMintPath: {
		declaredIn: 'packages/sign-in-core/src/contracts/mcp-portal-mint.ts',
		templates: [mcpSessionMintPath],
		run: matchMcpSessionMintPath,
	},
	matchPersonLinkTokenPath: {
		declaredIn: 'packages/sign-in-core/src/contracts/person-link-mint.ts',
		templates: [personLinkWebMintPath, personLinkCliMintPath, personLinkTuiGatewayMintPath],
		run: matchPersonLinkTokenPath,
	},
	parseApprovalsDeeplinkPath: {
		declaredIn: 'packages/sign-in-core/src/contracts/sign-in-navigation.ts',
		templates: [approvalsDeeplinkPath],
		run: parseApprovalsDeeplinkPath,
	},
	// The responder's page dispatch: the shell pages themselves, and the deeplink served as /approvals.
	// A new shell page is still discovered through isPublicSignInRoute's own route-table predicate.
	resolveSignedInNavigationTarget: {
		declaredIn: 'packages/sign-in-core/src/better-auth/sign-in-navigation.ts',
		templates: ['/approvals', '/me', '/people', approvalsDeeplinkPath],
		run: resolveSignedInNavigationTarget,
	},
};

/** The listed matcher a call names, when the call resolves to its own declaration. */
export function importedRouteMatcherOf(
	callee: ts.Expression,
	declaration: ts.Declaration | undefined,
): ImportedRouteMatcher | undefined {
	if (!ts.isIdentifier(callee) || declaration === undefined) return undefined;
	if (!Object.hasOwn(importedRouteMatchers, callee.text)) return undefined;
	const matcher = importedRouteMatchers[callee.text];
	return matcher?.declaredIn !== undefined &&
		declaration.getSourceFile().fileName.endsWith(matcher.declaredIn)
		? matcher
		: undefined;
}
