import { expect, it } from 'vitest';

import { importedRouteMatchers } from '#sign-in-test-support/fuzz/imported-route-matchers';
import { approvalsDeeplinkPath } from '#sign-in-test-support/fuzz/request-families/shell-approvals';

it('each listed path-family matcher admits exactly its classified templates as mints and nothing beside them', () => {
	const matcher = importedRouteMatchers['matchPersonLinkTokenPath'];
	if (matcher === undefined) throw new Error('The mint matcher is not listed');
	expect(matcher.templates.map((template) => matcher.run(template)?.kind)).toEqual([
		'mint',
		'mint',
		'mint',
	]);
	// The family's other members and its neighbours are not mints the classification would miss.
	for (const path of [
		'/api/fleet/organizations/{organization_id}/ws/other-token',
		'/api/fleet/organizations/{organization_id}/ws/web',
		'/api/fleet/person-link/{organization_id}',
		'/api/fleet/organizations/{organization_id}/ws/web-token/extra',
	])
		expect(matcher.run(path)?.kind, path).not.toBe('mint');
});

it('the machine session matcher admits only its own template, which the MCP matcher admits too', () => {
	const session = importedRouteMatchers['matchMcpSessionMintPath'];
	const every = importedRouteMatchers['matchMcpPortalMintPath'];
	if (session === undefined || every === undefined) throw new Error('An MCP matcher is not listed');
	expect(every.templates.map((template) => every.run(template)?.kind)).toEqual([
		'mint',
		'mint',
		'mint',
	]);
	expect(every.templates.filter((template) => session.run(template)?.kind === 'mint')).toEqual(
		session.templates,
	);
	for (const path of [
		'/api/fleet/organizations/{organization_id}/mcp-session-token',
		'/api/fleet/organizations/{organization_id}/workspaces/{workspace_id}/mcp-session-token/extra',
	])
		expect(every.run(path), path).toBeNull();
});

it('the approval deeplink matcher admits only one canonical UUIDv7 segment under /approvals/', () => {
	const matcher = importedRouteMatchers['parseApprovalsDeeplinkPath'];
	if (matcher === undefined) throw new Error('The approval deeplink matcher is not listed');
	expect(matcher.templates).toEqual([approvalsDeeplinkPath]);
	const requestId = '019a3dce-2000-7000-8000-0000000000a1';
	expect(matcher.run(approvalsDeeplinkPath.replace('{request_id}', requestId))).toEqual({
		kind: 'deeplink',
		requestId,
	});
	// The bare placeholder is not a request ID: the template is classified, never admitted as written.
	expect(matcher.run(approvalsDeeplinkPath)?.kind).toBe('refused');
	for (const path of [
		`/approvals/${requestId.toUpperCase()}`,
		'/approvals/019a3dce-2000-4000-8000-0000000000a1',
		'/approvals/not-a-uuid',
		'/approvals/',
		`/approvals/${requestId}/extra`,
		`/approvals/${requestId}/`,
	])
		expect(matcher.run(path)?.kind, path).toBe('refused');
	for (const path of ['/approvals', '/me', `/approval/${requestId}`, `/x/approvals/${requestId}`])
		expect(matcher.run(path)?.kind, path).toBe('notDeeplink');
});

it('the signed-in page dispatch serves each shell template as its page and only an admitted deeplink as the focused approval', () => {
	const matcher = importedRouteMatchers['resolveSignedInNavigationTarget'];
	if (matcher === undefined) throw new Error('The signed-in page dispatch is not listed');
	const requestId = '019a3dce-2000-7000-8000-0000000000a1';
	expect(
		matcher.templates.map(
			(template) => matcher.run(template.replace('{request_id}', requestId))?.kind,
		),
	).toEqual(['page', 'page', 'page', 'focusedApproval']);
	for (const path of [
		approvalsDeeplinkPath,
		'/approvals/not-a-uuid',
		`/approvals/${requestId}/extra`,
		'/organization-admin',
		'/sign-in',
	])
		expect(matcher.run(path), path).toBeNull();
});
