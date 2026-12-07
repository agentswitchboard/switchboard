import {
	deviceCode,
	epochMillisecondsSchema,
	uuid7Schema,
	type PersonLinkCallName,
} from '@agent-collaboration/sign-in-core';
import {
	createMemoryProofKeyStore,
	requireFleetTarget,
	runFleetAdminCommand,
	signInFleetCli,
	type FleetAdminCall,
	type FleetAdminOutcome,
} from '@agent-collaboration/sign-in-owner-cli';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointCentralPublicOrigin } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import {
	jointCentralCommit,
	jointHost,
	jointSelected,
	startSelectedJoint,
} from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { fleetCliIoFor } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
// A case whose `finally` never runs leaves its central process running; this file's teardown ends it.
useCentralProcessTeardown();
const ownerEmail = 'owner@example.invalid';
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d230');
const machineId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d231');
const unavailableWorkspace = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d232');
const deviceDecisionPath = '/internal/device-login-decisions';

// 0028 OrganizationWorkspacePage requires DEL-04 central; workerd stays on pre-0028 eea376f602 until Router PR #530 merges.
describe.runIf(jointSelected && jointHost === 'node')(
	`Device approval workspace pages over the person link, ${jointHost} sign-in + real central at ${jointCentralCommit.slice(0, 10)}`,
	() => {
		it("lists both of central's workspace pages over the person link and keeps the original approval across a conflict and a replay", async (): Promise<void> => {
			// Arrange: the owner, the organization and the owner CLI's person link.
			const now = controlledSignInClock.now();
			const joint = await startSelectedJoint({
				authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
				machineLogin: { routerClientId, machineAudience: `${jointCentralPublicOrigin}/machine` },
			});
			const { harness } = joint;
			try {
				await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
				const organizationId = await ensureLocalOwnerOrganization({
					auth: harness.auth,
					database: harness.database,
				});
				const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: '{}',
				});
				expect(bootstrap.status).toBe(200);
				await harness.settleDeferredWork();
				const io = fleetCliIoFor({ harness, cookie: harness.cookie(), now: () => now, sent: [] });
				const target = requireFleetTarget({ ...harness.target, organizationId });
				const store = createMemoryProofKeyStore(webSignInCrypto);
				const session = await signInFleetCli({ target, store, io });
				// Each command mints one CLI token; both mints share one bucket of 30 per minute per
				// address (H3), so the seeding spreads its commands over addresses, 25 at a time.
				let commands = 0;
				const command = async <Name extends PersonLinkCallName>(
					request: FleetAdminCall<Name>,
				): Promise<FleetAdminOutcome<Name>> => {
					harness.useBrowser(`device-pages-cli-${String(Math.floor(commands / 25))}`);
					commands += 1;
					return runFleetAdminCommand({
						target,
						store,
						session,
						request,
						io,
						confirmSecondFactor: async () => false,
					});
				};
				const ids = createWebSignInCapabilities({
					now: () => epochMillisecondsSchema.parse(now),
				}).ids;

				// Arrange: 101 workspaces, one more than central's page, created over the person link.
				const seeded: { readonly workspaceId: string; readonly name: string }[] = [];
				for (let index = 0; index < 101; index += 1) {
					const operationId = ids.nextId();
					const name = `Joint page workspace ${String(index).padStart(3, '0')}`;
					expect(
						await command({
							call: 'createOrganizationWorkspace',
							body: { operationId, name, description: '' },
						}),
					).toEqual({
						kind: 'answered',
						answer: {
							result: 'created',
							workspace: { workspaceId: operationId, name, description: '', state: 'active' },
						},
					});
					seeded.push({ workspaceId: operationId, name });
				}
				const sorted = seeded.toSorted((left, right) =>
					left.workspaceId.localeCompare(right.workspaceId),
				);
				const cursor = sorted[99]?.workspaceId;
				const last = sorted[100];
				const first = sorted[0];
				if (cursor === undefined || last === undefined || first === undefined)
					throw new Error('Expected two seeded workspace pages');
				const decisions = joint.link.captureReplies(({ path }) => path === deviceDecisionPath);

				// Act: a machine asks to join, and the person lists its choices page by page.
				const start = await harness.auth('/api/auth/device/code', {
					method: 'POST',
					headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
					body: new URLSearchParams({
						client_id: routerClientId,
						machine_id: machineId,
						machine_label: 'Joint paging Mac',
						organization_id: organizationId,
					}),
				});
				expect(start.status).toBe(200);
				const { user_code: userCode } = z
					.object({ user_code: z.string() })
					.parse(await start.json());
				const page = await harness.auth(`/device?user_code=${encodeURIComponent(userCode)}`);
				expect(page.status).toBe(200);
				const html = await page.text();
				const firstPage = await command({
					call: 'listOrganizationWorkspaces',
					body: { operationId: ids.nextId(), after: null, limit: 100 },
				});
				const secondPage = await command({
					call: 'listOrganizationWorkspaces',
					body: { operationId: ids.nextId(), after: cursor, limit: 100 },
				});

				// Assert: sign-in renders no list itself; central's pages chain at the 100th row.
				// C3: the device page's island lists workspaces over central's /ws/web, so its CSP names
				// central's one exact origin and no wildcard.
				expect(
					page.headers
						.get('content-security-policy')
						?.split(';')
						.map((directive) => directive.trim())
						.find((directive) => directive.startsWith('connect-src ')),
				).toBe(`connect-src 'self' ${joint.publicLink.webSocketOrigin}`);
				// The page is a client island: its initial HTML carries the device-approval island's
				// state in review, never a server-rendered workspace list.
				expect(html).toContain('data-sign-in-island=""');
				expect(html).toContain('&quot;kind&quot;:&quot;device-approval&quot;');
				expect(html).toContain('&quot;device&quot;:{&quot;kind&quot;:&quot;review&quot;');
				for (const { workspaceId } of seeded) expect(html).not.toContain(workspaceId);
				if (firstPage.kind !== 'answered' || secondPage.kind !== 'answered')
					throw new Error('Central did not answer a workspace page');
				expect([firstPage.answer.workspaces.length, firstPage.answer.next]).toEqual([100, cursor]);
				// Each entry names the caller's own membership: the owner created, so manages, each one.
				expect(secondPage.answer).toEqual({
					workspaces: [
						{
							workspace: { ...last, description: '', state: 'active' },
							callerMembership: 'activeManager',
						},
					],
					next: null,
				});
				expect(
					[...firstPage.answer.workspaces, ...secondPage.answer.workspaces].map(
						({ workspace }) => workspace.workspaceId,
					),
				).toEqual(sorted.map(({ workspaceId }) => workspaceId));

				// Act + Assert: central, which owns workspace state, refuses a workspace it does not hold.
				const approve = (workspaceId: string): Promise<Response> =>
					harness.auth('/api/auth/machine-login/approve', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: harness.issuer },
						body: JSON.stringify({ userCode, allowedWorkspaces: [workspaceId] }),
					});
				const refused = await approve(unavailableWorkspace);
				expect([refused.status, await refused.json()]).toEqual([
					403,
					{ error: 'access_denied', reason: { kind: 'unknownWorkspace' } },
				]);
				const approved = await approve(last.workspaceId);
				expect(approved.status).toBe(200);
				const approval = z
					.strictObject({
						enrollmentId: z.uuidv7(),
						label: z.literal('Joint paging Mac'),
						allowedWorkspaces: z.tuple([z.literal(last.workspaceId)]),
					})
					.parse(await approved.json());

				// The effects of the approval, as central records them, read over the person link.
				const readRecords = async (
					after: string | null,
				): Promise<{
					readonly records: readonly { readonly kind: string }[];
					readonly next: string | null;
				}> => {
					const answered = await command({
						call: 'readOrganizationChangeRecords',
						body: { after, limit: 100 },
					});
					if (answered.kind !== 'answered' || answered.answer.result !== 'records')
						throw new Error('Central did not answer the change records');
					return answered.answer;
				};
				async function readApprovalEffects(): Promise<unknown> {
					const initial = await readRecords(null);
					expect(initial.records).toHaveLength(100);
					const rest = await readRecords(initial.next);
					expect(rest.next).toBeNull();
					const records = [...initial.records, ...rest.records];
					expect(records.filter(({ kind }) => kind === 'workspaceCreated')).toHaveLength(101);
					// Approval stores the pending enrollment; only token activation records machineEnrolled.
					expect(records.some(({ kind }) => kind === 'machineEnrolled')).toBe(false);
					const localCode = await harness.database
						.select({
							status: deviceCode.status,
							enrollmentId: deviceCode.enrollmentId,
							machineId: deviceCode.machineId,
						})
						.from(deviceCode)
						.where(eq(deviceCode.userCode, userCode));
					expect(localCode).toEqual([
						{ status: 'approved', enrollmentId: approval.enrollmentId, machineId },
					]);
					return { records, localCode };
				}
				const effects = await readApprovalEffects();

				// Act + Assert: a different selection conflicts; the original one replays unchanged.
				const conflict = await approve(first.workspaceId);
				expect([conflict.status, await conflict.json()]).toEqual([
					409,
					{ error: 'access_denied', reason: { kind: 'requestConflict' } },
				]);
				expect(await readApprovalEffects()).toEqual(effects);
				const replay = await approve(last.workspaceId);
				expect([replay.status, await replay.json()]).toEqual([200, approval]);
				expect(await readApprovalEffects()).toEqual(effects);
				const approvedByCentral = { result: 'approved', ...approval };
				expect(decisions.map(({ status, body }) => [status, body])).toEqual([
					[200, { result: 'refused', reason: { kind: 'unknownWorkspace' } }],
					[200, approvedByCentral],
					[200, { result: 'refused', reason: { kind: 'requestConflict' } }],
					[200, approvedByCentral],
				]);
			} finally {
				await joint.close();
			}
		});
	},
);
