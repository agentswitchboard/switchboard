import { matchPersonLinkTokenPath } from '@agent-collaboration/sign-in-core';
import ts from 'typescript';

import {
	personLinkCliMintPath,
	personLinkWebMintPath,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';

/**
 * A route matcher the outer predicate calls that names a path family, not literal paths: the
 * mint routes carry the organization in their path. The scanners cannot read its body, so each
 * one is listed here by name and declaring file, with the route templates it admits and the real
 * function to run. Any other helper still fails the scan.
 */
interface ImportedRouteMatcher {
	readonly declaredIn: string;
	/** The classified paths the matcher admits, one placeholder per variable segment. */
	readonly templates: readonly string[];
	/** The matcher's own answer for a path. */
	readonly run: (pathname: string) => { readonly kind: string } | null;
}

export const importedRouteMatchers: Readonly<Record<string, ImportedRouteMatcher>> = {
	matchPersonLinkTokenPath: {
		declaredIn: 'packages/sign-in-core/src/contracts/person-link-mint.ts',
		templates: [personLinkWebMintPath, personLinkCliMintPath],
		run: matchPersonLinkTokenPath,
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
