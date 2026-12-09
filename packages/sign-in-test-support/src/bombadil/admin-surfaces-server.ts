/**
 * Starts the admin fixture surfaces on loopback. Each posted state change must match the fixture's
 * strict event schema; anything else is answered 400 and shows up in the reach log.
 */
import { fileURLToPath } from 'node:url';

import { adminFixtureEventSchema } from '#sign-in-test-support/bombadil/admin-surfaces-seed';
import {
	startFixtureSurfaceServer,
	type FixtureSurfaceServer,
} from '#sign-in-test-support/bombadil/fixture-surface-server';

const adminAppEntryPath = fileURLToPath(new URL('admin-surfaces-app.tsx', import.meta.url));

export function startAdminSurfacesServer(): Promise<FixtureSurfaceServer> {
	return startFixtureSurfaceServer({
		title: 'Switchboard Bombadil admin surfaces',
		appEntryPath: adminAppEntryPath,
		acceptDecision: (decoded) => adminFixtureEventSchema.safeParse(decoded).success,
	});
}
