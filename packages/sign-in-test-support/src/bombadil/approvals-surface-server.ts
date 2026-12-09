/**
 * Starts the approvals fixture surface on loopback. Provider decisions must pass the product's own
 * `m2DecideCallRequestSchema`; session-action decisions must match the fixture's strict wire body.
 * Anything else is answered 400 and shows up in the reach log.
 */
import { fileURLToPath } from 'node:url';

import { m2DecideCallRequestSchema } from '@agent-collaboration/switchboard-auth-ui/approvals';

import { approvalsSessionDecisionPostSchema } from '#sign-in-test-support/bombadil/approvals-surface-seed';
import {
	startFixtureSurfaceServer,
	type FixtureSurfaceServer,
} from '#sign-in-test-support/bombadil/fixture-surface-server';

const approvalsAppEntryPath = fileURLToPath(new URL('approvals-surface-app.tsx', import.meta.url));

export function startApprovalsSurfaceServer(): Promise<FixtureSurfaceServer> {
	return startFixtureSurfaceServer({
		title: 'Switchboard Bombadil approvals surface',
		appEntryPath: approvalsAppEntryPath,
		acceptDecision: (decoded) =>
			m2DecideCallRequestSchema.safeParse(decoded).success ||
			approvalsSessionDecisionPostSchema.safeParse(decoded).success,
	});
}
