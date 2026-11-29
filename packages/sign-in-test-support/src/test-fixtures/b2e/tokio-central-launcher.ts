import { access } from 'node:fs/promises';

import { z } from 'zod';

import {
	startCentralControlProcess,
	type CentralAnswer,
} from '#sign-in-test-support/test-fixtures/b2e/central-control-process';

/**
 * Real Tokio central with the sign-in link, from central's test-only launcher (codex-router
 * `crates/codex-router-debug-hosts/src/bin/central_sign_in_launcher.rs`, feature
 * `signin-test-support`). It speaks the shared control protocol; SIGTERM shuts it down and
 * removes the link socket. Sign-in reaches only the private socket; people and machines dial
 * `/ws/web`, `/ws/cli` and `/link` on its loopback TCP `linkOrigin`.
 */
export interface TokioCentralSettings {
	readonly launcherPath: string;
	readonly root: string;
	readonly socket: string;
	readonly issuer: string;
	readonly audience: string;
	readonly adminAudience: string;
	/** The audience of machine access tokens; the launcher requires it. */
	readonly machineAudience: string;
	/** The audiences of sign-in's web and CLI person-link tokens, for `/ws/web` and `/ws/cli`. */
	readonly webLinkAudience: string;
	readonly cliLinkAudience: string;
	/** The one browser origin `/ws/web` admits: sign-in's own. */
	readonly allowedWebOrigin: string;
	readonly publicOrigin: string;
	readonly jwksUrl: string;
	readonly serviceId: string;
	/** Required by the launcher's flags for consumer compatibility; it creates nothing. */
	readonly legacyOrganization: string;
	/** The launcher clock's first instant, for every organization it opens. */
	readonly fixedTimeMs: number;
}

const readinessSchema = z.strictObject({
	baseUrl: z.url(),
	socket: z.string().min(1),
	linkOrigin: z.url().refine((origin) => new URL(origin).hostname === '127.0.0.1', {
		message: 'central public routes must bind loopback',
	}),
});

export interface TokioCentral {
	readonly baseUrl: string;
	readonly socket: string;
	/** `http://127.0.0.1:<port>`: central's public `/ws/web`, `/ws/cli` and `/link`. */
	readonly linkOrigin: string;
	readonly setTime: (milliseconds: number) => Promise<CentralAnswer>;
	readonly observe: (organization: string) => Promise<CentralAnswer>;
	readonly diagnostics: readonly string[];
	readonly pid: number;
	readonly exited: Promise<number | null>;
	readonly close: () => Promise<number | null>;
}

export async function startTokioCentral(settings: TokioCentralSettings): Promise<TokioCentral> {
	const central = await startCentralControlProcess({
		executable: settings.launcherPath,
		arguments: [
			['--root', settings.root],
			['--socket', settings.socket],
			['--issuer', settings.issuer],
			['--audience', settings.audience],
			['--admin-audience', settings.adminAudience],
			['--machine-audience', settings.machineAudience],
			['--web-link-audience', settings.webLinkAudience],
			['--cli-link-audience', settings.cliLinkAudience],
			['--allowed-web-origin', settings.allowedWebOrigin],
			['--public-origin', settings.publicOrigin],
			['--jwks-url', settings.jwksUrl],
			['--service-id', settings.serviceId],
			['--legacy-organization', settings.legacyOrganization],
			['--fixed-time-ms', String(settings.fixedTimeMs)],
		].flat(),
		readinessSchema,
		shutdown: 'sigterm',
	});
	if (central.readiness.socket !== settings.socket) {
		await central.close();
		throw new Error('Central launcher bound another socket');
	}
	await access(central.readiness.socket);
	return {
		baseUrl: central.readiness.baseUrl,
		socket: central.readiness.socket,
		linkOrigin: central.readiness.linkOrigin,
		setTime: central.setTime,
		observe: central.observe,
		diagnostics: central.diagnostics,
		pid: central.pid,
		exited: central.exited,
		close: central.close,
	};
}
