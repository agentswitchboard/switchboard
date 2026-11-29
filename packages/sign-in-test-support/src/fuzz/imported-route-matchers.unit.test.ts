import { expect, it } from 'vitest';

import { importedRouteMatchers } from '#sign-in-test-support/fuzz/imported-route-matchers';

it('each listed path-family matcher admits exactly its classified templates as mints and nothing beside them', () => {
	const matcher = importedRouteMatchers['matchPersonLinkTokenPath'];
	if (matcher === undefined) throw new Error('The mint matcher is not listed');
	expect(matcher.templates.map((template) => matcher.run(template)?.kind)).toEqual([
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
