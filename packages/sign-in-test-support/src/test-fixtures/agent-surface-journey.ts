import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, vi } from 'vitest';
import { z } from 'zod';

import {
	jointArtifactsDirectory,
	jointCentralCheckoutDirectory,
	jointCentralNode,
} from '#sign-in-test-support/test-fixtures/b2e/joint-central-pins';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import { startJointNode } from '#sign-in-test-support/test-fixtures/b2e/joint-node-central';
import { startJointWorkerd } from '#sign-in-test-support/test-fixtures/b2e/joint-workerd-central';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import * as localAuth from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	launchProofBrowser,
	type PlaywrightBrowserPage,
} from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	startScriptedModelUpstream,
	type ScriptedModel,
} from '#sign-in-test-support/test-fixtures/scripted-model-upstream';
import { startStandInCentralApprovals } from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

export type JourneyHost = 'node' | 'cloudflare';
type Harness = Awaited<ReturnType<typeof localAuth.startLocalAuthHarness>>;

interface JourneyServer {
	readonly harness: Harness;
	readonly close: () => Promise<void>;
	readonly workspaceNames: (organizationId: string) => Promise<readonly string[] | null>;
}
const snapshotSchema = z.object({ workspaces: z.array(z.object({ name: z.string() })) });

async function startCentralJourney(
	host: JourneyHost,
	model: ScriptedModel,
	signal: AbortSignal,
): Promise<JourneyServer> {
	// The two B2e factories own Central setup but do not expose the optional composer binding.
	// Add it only at fixture construction, retaining the real host, DB, link and Central observation.
	const start = localAuth.startLocalAuthHarness;
	const configure = vi.spyOn(localAuth, 'startLocalAuthHarness').mockImplementationOnce((options) =>
		start({
			turnstileSecret: 'published-test',
			...options,
			host,
			composerProxy: model.target,
			startupSignal: signal,
		}),
	);
	const authenticatorClock = controlledSignInClock;
	let joint: JointFixture;
	try {
		joint =
			host === 'node'
				? await startJointNode({
						authenticatorClock,
						artifactsDirectory: jointArtifactsDirectory() ?? '',
					})
				: await startJointWorkerd({
						authenticatorClock,
						checkoutDirectory: jointCentralCheckoutDirectory() ?? '',
						node: jointCentralNode() ?? '',
					});
	} finally {
		configure.mockRestore();
	}
	return {
		harness: joint.harness,
		close: () => joint.close(),
		workspaceNames: async (organizationId) =>
			snapshotSchema.parse(await joint.observe(organizationId)).workspaces.map((row) => row.name),
	};
}

async function startLocalJourney(
	host: JourneyHost,
	model: ScriptedModel,
	signal: AbortSignal,
): Promise<JourneyServer> {
	const central = await startStandInCentralApprovals({
		views: [],
		endedAt: '2030-01-01T00:00:00Z',
	});
	try {
		const harness = await localAuth.startLocalAuthHarness({
			host,
			turnstileSecret: 'published-test',
			issuerHostname: 'localhost',
			composerProxy: model.target,
			centralWebSocketOrigin: central.webSocketOrigin,
			startupSignal: signal,
		});
		return {
			harness,
			close: () =>
				withNativeBrowserCleanup(
					() => harness.close(),
					() => central.close(),
				),
			workspaceNames: async () => {
				// This fixture can only witness attempted creates. Actual workspace rows require the B2e pairing.
				expect(
					central.calls.filter((call) => call.call === 'createOrganizationWorkspace'),
				).toHaveLength(0);
				return null;
			},
		};
	} catch (error) {
		await central.close();
		throw error;
	}
}

export async function withAgentJourney(props: {
	readonly host: JourneyHost;
	readonly signal: AbortSignal;
	readonly realCentral: boolean;
	readonly width: number;
	readonly height: number;
	readonly prepare: (harness: Harness, model: ScriptedModel) => Promise<string>;
	readonly observe: (
		proof: PlaywrightBrowserPage,
		model: ScriptedModel,
		workspaceNames: () => Promise<readonly string[] | null>,
	) => Promise<void>;
}): Promise<void> {
	const { host, signal, width, height } = props;
	const model = await startScriptedModelUpstream();
	let server: JourneyServer | undefined;
	try {
		server = await (props.realCentral ? startCentralJourney : startLocalJourney)(
			host,
			model,
			signal,
		);
		const { harness, workspaceNames } = server;
		expect(harness.signInHost).toBe(host);
		const organizationId = await props.prepare(harness, model);
		if (props.realCentral) {
			const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			});
			expect(bootstrap.status).toBe(200);
			await harness.settleDeferredWork();
		}
		const evidence = await mkdtemp(path.join(tmpdir(), 'agent-surface-'));
		const proof = await launchProofBrowser({
			evidence,
			origin: harness.issuer,
			width,
			scenarioSignal: signal,
		});
		try {
			const { page } = proof;
			page.setDefaultTimeout(10_000);
			await page.setViewportSize({ width, height });
			await page.clock.install({ time: controlledSignInClock.now() });
			const errors: string[] = [];
			const expectedNetworkErrors: number[] = [];
			page.on('pageerror', (error) => errors.push(error.message));
			page.on('response', (response) => {
				if (
					new URL(response.url()).pathname === '/api/ui/compose' &&
					[429, 502].includes(response.status())
				)
					expectedNetworkErrors.push(response.status());
			});
			page.on('console', (message) => {
				if (message.type() !== 'error') return;
				// Chromium itself reports deliberately refused HTTP requests. Match the exact route and status once.
				const index = expectedNetworkErrors.findIndex(
					(status) =>
						message.location().url === harness.issuer + '/api/ui/compose' &&
						message
							.text()
							.startsWith(
								`Failed to load resource: the server responded with a status of ${status}`,
							),
				);
				if (index >= 0) expectedNetworkErrors.splice(index, 1);
				else errors.push(message.text());
			});
			await page.addInitScript(() =>
				document.addEventListener('securitypolicyviolation', (event) =>
					console.error(`CSP violation: ${event.effectiveDirective}:${event.blockedURI}`),
				),
			);
			await installOrganizationBrowserCookie({
				page: proof,
				issuer: harness.issuer,
				cookie: harness.cookie(),
			});
			await page.goto(harness.issuer + '/me');
			await props.observe(proof, model, () => workspaceNames(organizationId));
			expect(model.violations).toEqual([]);
			expect(errors).toEqual([]);
		} finally {
			await proof.close();
		}
		await rm(evidence, { recursive: true, force: true });
	} finally {
		await withNativeBrowserCleanup(
			() => model.close(),
			async () => {
				await server?.close();
			},
		);
	}
}
