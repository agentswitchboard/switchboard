import {
	callPersonLink,
	epochMillisecondsSchema,
	type PersonLinkCallBody,
	type PersonLinkCallName,
	type PersonLinkCallOutcome,
} from '@agent-collaboration/sign-in-core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import {
	jointCentralCommit,
	jointHost,
	jointSelected,
	startSelectedJoint,
} from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { openDirectPersonLink } from '#sign-in-test-support/test-fixtures/direct-person-link';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { startOrganizationAdminBrowser } from '#sign-in-test-support/test-fixtures/organization-admin-page-driver';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
// A case whose `finally` never runs leaves its central process running; this file's teardown ends it.
useCentralProcessTeardown();
const ownerEmail = 'owner@example.invalid';
const memberEmail = 'member@example.invalid';

/** Central's own records and workspaces for one organization, read from its rows. */
const observedSchema = z.looseObject({
	records: z.array(
		z.looseObject({ kind: z.string(), requestId: z.string(), targetId: z.string() }),
	),
	workspaces: z.array(z.strictObject({ workspaceId: z.string(), name: z.string() })),
	usedRequests: z.array(z.strictObject({ id: z.string() })),
});
type Observed = z.infer<typeof observedSchema>;

interface OwnerAtCentral {
	readonly joint: JointFixture;
	readonly ownerId: string;
	readonly organizationId: string;
	readonly ownerCookie: string;
	readonly observe: () => Promise<Observed>;
}

/** The owner signs in, creates the organization (stamped at real central) and bootstraps. */
async function ownerAtCentral(): Promise<OwnerAtCentral> {
	const now = controlledSignInClock.now();
	const joint = await startSelectedJoint({
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
	});
	try {
		const { harness } = joint;
		const ownerId = await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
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
		// The organization's and owner's floors reach central through the after-response drain.
		await harness.settleDeferredWork();
		return {
			joint,
			ownerId,
			organizationId,
			ownerCookie: harness.cookie(),
			observe: async () => observedSchema.parse(await joint.observe(organizationId)),
		};
	} catch (error) {
		await joint.close();
		throw error;
	}
}

/**
 * One call on a person link the person opens with their browser credential, as the Workspaces
 * island does: a web mint with the session cookie, then central's own `/ws/web`. The answer is
 * decoded by the production strict codec, so `answered` means central's reply matched it exactly.
 */
async function personCall<Name extends PersonLinkCallName>(
	owner: OwnerAtCentral,
	cookie: string,
	call: Name,
	body: PersonLinkCallBody<Name>,
): Promise<PersonLinkCallOutcome<Name> | { readonly kind: 'not-opened' }> {
	const { link } = await openDirectPersonLink({
		issuer: owner.joint.harness.issuer,
		organizationId: owner.organizationId,
		credential: { kind: 'web', cookie },
		nowMilliseconds: () => controlledSignInClock.now(),
		nextId: () => controlledSignInIds.nextId(),
	});
	if (link.kind === 'not-opened') return link;
	try {
		return await callPersonLink({
			socket: link.socket,
			call,
			correlationId: controlledSignInIds.nextId(),
			organizationId: owner.organizationId,
			body,
		});
	} finally {
		link.close();
	}
}

/** Central's answer to one call; anything else (a refusal, a closed link, a shape central's strict
 * codec refused) fails the case with what came. */
function answerOf<TAnswer>(
	outcome:
		| { readonly kind: 'answered'; readonly answer: TAnswer }
		| { readonly kind: 'refused' | 'reconnect' | 'protocol-violation' | 'not-opened' },
): TAnswer {
	if (outcome.kind !== 'answered') throw new Error(`No answer: ${JSON.stringify(outcome)}`);
	return outcome.answer;
}

/** The owner's workspace, created over their own person link; central enrolls them as its manager. */
async function ownerWorkspace(owner: OwnerAtCentral, name: string): Promise<string> {
	const created = answerOf(
		await personCall(owner, owner.ownerCookie, 'createOrganizationWorkspace', {
			operationId: controlledSignInIds.nextId(),
			name,
			description: '',
		}),
	);
	if (created.result !== 'created') throw new Error(`Create refused: ${created.reason.kind}`);
	return created.workspace.workspaceId;
}

/** A second person joins the organization through a real invitation; no workspace is theirs. */
async function memberJoins(owner: OwnerAtCentral): Promise<string> {
	const { harness } = owner.joint;
	const invited = await peoplePost(
		harness,
		'invite-member',
		{ organizationId: owner.organizationId, email: memberEmail, role: 'member' },
		owner.ownerCookie,
	);
	const invitationId = z.object({ id: z.uuidv7() }).parse(await invited.json()).id;
	await signInConfirmedPeopleBrowser({ harness, email: memberEmail });
	expect((await peoplePost(harness, 'accept-invitation', { invitationId })).status).toBe(200);
	await harness.settleDeferredWork();
	return harness.cookie();
}

const pairingLabel =
	jointHost === 'node' ? 'Node sign-in + Tokio central' : 'workerd sign-in + workerd central';

// The person Board and direct-nudge calls and the
// Workspaces `Boards & Inbox | Manage` page, against real central at the pinned commit. Selected
// only with the pinned artifacts; a selected run never skips a case. No person call opens a thread
// or seats an agent session, so the populated thread, the Mac filter and a delivered nudge are not
// reachable here. An empty page has no activity timestamp or continuation cursor. Populated
// paging is covered by the Boards client tests and rendering by the Boards browser tests.
describe.runIf(jointSelected)(
	`Workspaces Boards & Inbox, ${pairingLabel} at ${jointCentralCommit.slice(0, 10)} (V4)`,
	() => {
		it("the owner's five Board calls are answered by central over the signed /ws/web link in the strict wire shape; writes with nothing to land on are refused, and an exact retry of each write's operation is answered the same", async () => {
			// Arrange: a workspace the owner manages; no thread or seated session exists in it.
			const owner = await ownerAtCentral();
			try {
				const workspaceId = await ownerWorkspace(owner, 'research');
				const absentThreadId = controlledSignInIds.nextId();
				const post = {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					threadId: absentThreadId,
					body: 'Ship the **release** checklist.',
					addressees: [],
				};
				const nudge = {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					targetMachineId: controlledSignInIds.nextId(),
					targetSessionId: 'claude-session-not-seated',
					body: 'Are you still on the checklist?',
				};
				const passagesBefore = owner.joint.publicLink.passages.length;
				const before = await owner.observe();
				// Act: each call on its own freshly minted person link, as the page sends them.
				const threads = await personCall(owner, owner.ownerCookie, 'listWorkspaceThreads', {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					after: null,
					limit: 100,
				});
				const posts = await personCall(owner, owner.ownerCookie, 'listThreadPosts', {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					threadId: absentThreadId,
					order: 'ascending',
					cursor: null,
					limit: 100,
				});
				const inbox = await personCall(owner, owner.ownerCookie, 'fetchPersonInbox', {
					operationId: controlledSignInIds.nextId(),
					workspaceId: null,
					after: null,
					limit: 100,
				});
				const posted = await personCall(owner, owner.ownerCookie, 'postToThread', post);
				const postedAgain = await personCall(owner, owner.ownerCookie, 'postToThread', post);
				const nudged = await personCall(owner, owner.ownerCookie, 'sendPersonDirectNudge', nudge);
				const nudgedAgain = await personCall(
					owner,
					owner.ownerCookie,
					'sendPersonDirectNudge',
					nudge,
				);
				const after = await owner.observe();
				// Assert: central answered every call; the production strict codec accepted each reply.
				expect(answerOf(threads)).toEqual({ threads: [], next: null });
				expect(answerOf(posts)).toEqual({ posts: [], actors: [], nextCursor: null });
				expect(answerOf(inbox)).toEqual({ items: [], next: null });
				// A post to a thread the workspace does not hold is refused, and so is its exact retry.
				expect(answerOf(posted)).toEqual({ result: 'refused', reason: { kind: 'threadNotFound' } });
				expect(answerOf(postedAgain)).toEqual(answerOf(posted));
				// No session is seated at that address: central refuses the nudge rather than queueing it.
				expect(answerOf(nudged)).toEqual({ result: 'refused', reason: { kind: 'unknownSession' } });
				expect(answerOf(nudgedAgain)).toEqual(answerOf(nudged));
				// Each call went over its own link to central's person route, never through sign-in.
				expect(
					owner.joint.publicLink.passages
						.slice(passagesBefore)
						.map(({ path, status }) => [path, status]),
				).toEqual(
					Array.from({ length: 7 }, () => [
						`/v1/organizations/${owner.organizationId}/ws/web`,
						101,
					]),
				);
				// The refused writes changed nothing central records for the organization.
				expect(after.workspaces).toEqual(before.workspaces);
				expect(after.records).toEqual(before.records);
			} finally {
				await owner.joint.close();
			}
		});

		it("a person who is not a member of any workspace is refused notPermitted: on the link for the threads and inbox reads, in the reply for a post and a nudge; central's records are unchanged", async () => {
			// Arrange: the owner's workspace; a second person who joined the organization only.
			const owner = await ownerAtCentral();
			try {
				const workspaceId = await ownerWorkspace(owner, 'research');
				const memberCookie = await memberJoins(owner);
				const before = await owner.observe();
				// Act
				const threads = await personCall(owner, memberCookie, 'listWorkspaceThreads', {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					after: null,
					limit: 10,
				});
				const posted = await personCall(owner, memberCookie, 'postToThread', {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					threadId: controlledSignInIds.nextId(),
					body: 'Not mine to post.',
					addressees: [],
				});
				const nudged = await personCall(owner, memberCookie, 'sendPersonDirectNudge', {
					operationId: controlledSignInIds.nextId(),
					workspaceId,
					targetMachineId: controlledSignInIds.nextId(),
					targetSessionId: 'claude-session-not-seated',
					body: 'Not mine to nudge.',
				});
				const inbox = await personCall(owner, memberCookie, 'fetchPersonInbox', {
					operationId: controlledSignInIds.nextId(),
					workspaceId: null,
					after: null,
					limit: 10,
				});
				const after = await owner.observe();
				// Assert: the reads are refused on the link itself (their replies have no refusal); the
				// writes are answered with their own `refused`, the way the composer reports it.
				const linkRefusal = { kind: 'refused', reason: { kind: 'notPermitted' } };
				expect([threads, inbox]).toEqual([linkRefusal, linkRefusal]);
				expect(answerOf(posted)).toEqual({ result: 'refused', reason: { kind: 'notPermitted' } });
				expect(answerOf(nudged)).toEqual({ result: 'refused', reason: { kind: 'notPermitted' } });
				expect(after.workspaces).toEqual(before.workspaces);
				expect(after.records).toEqual(before.records);
			} finally {
				await owner.joint.close();
			}
		});

		it('the Workspaces page opens on Boards & Inbox by default with one title and all three owner tabs right-aligned; Manage (?tab=manage) still creates, switching back drops ?tab and reads threads and the inbox from central over /ws/web, ?tab=manage reopens Manage, and the shell keeps four destinations on desktop and phone', async () => {
			// Arrange
			const owner = await ownerAtCentral();
			const browser = await startOrganizationAdminBrowser({
				harness: owner.joint.harness,
				cookie: owner.ownerCookie,
			});
			try {
				const page = await browser.openPage();
				// Act 1: the page as served with no `tab`.
				const served = await page.workspacesHeader();
				const servedSearch = await page.search();
				const desktopNavigation = await page.navigationLabels('Signed-in navigation');
				// Assert 1 (V4/D4): one `Workspaces` title, the sub-tabs right of it, Boards & Inbox selected.
				expect(served).toEqual({
					headings: ['Workspaces'],
					tabs: [
						{ label: 'Boards & Inbox', selected: true },
						{ label: 'Manage', selected: false },
						{ label: 'Signing keys', selected: false },
					],
					tabsRightAligned: true,
					statusElements: 1,
				});
				expect(servedSearch).toBe('');
				expect(desktopNavigation).toEqual(['Approvals', 'Workspaces', 'People', 'Security']);

				// Act 2: the person chooses Manage and creates a workspace (the page reloads after it).
				await page.chooseWorkspacesTab('Manage');
				const manageSearch = await page.search();
				const manageHeader = await page.workspacesHeader();
				expect(await page.submitCreate({ name: 'research' })).toBe('Workspace created.');
				const reloadedSearch = await page.search();
				const workspaceId = (await owner.observe()).workspaces.find(
					(workspace) => workspace.name === 'research',
				)?.workspaceId;
				// Assert 2: Manage is named in the URL, so the reload after the create stays on it.
				expect(manageSearch).toBe('?tab=manage');
				expect(manageHeader.tabs).toEqual([
					{ label: 'Boards & Inbox', selected: false },
					{ label: 'Manage', selected: true },
					{ label: 'Signing keys', selected: false },
				]);
				expect(reloadedSearch).toBe('?tab=manage');
				expect(workspaceId).toBeDefined();

				// Act 3: the person chooses Boards & Inbox again.
				const callsBefore = page.calls.length;
				const answersBefore = page.answers.length;
				await page.chooseWorkspacesTab('Boards & Inbox');
				const boardsText = await page.boardsSettledText();
				// Assert 3: the island read the workspace's threads and the person's inbox from central,
				// central answered both, the page shows what it answered, and the default drops `tab`.
				expect(page.calls.slice(callsBefore)).toEqual([
					{
						call: 'listWorkspaceThreads',
						body: { operationId: expect.any(String), workspaceId, after: null, limit: 100 },
					},
					{
						call: 'fetchPersonInbox',
						body: { operationId: expect.any(String), workspaceId: null, after: null, limit: 100 },
					},
				]);
				expect(page.answers.slice(answersBefore)).toEqual([
					{ call: 'listWorkspaceThreads', body: { threads: [], next: null } },
					{ call: 'fetchPersonInbox', body: { items: [], next: null } },
				]);
				expect(boardsText).toContain('Nothing names you here.');
				expect(boardsText).toContain('No threads match.');
				expect(await page.search()).toBe('');
				expect(await page.workspacesHeader()).toMatchObject({
					headings: ['Workspaces'],
					tabs: [
						{ label: 'Boards & Inbox', selected: true },
						{ label: 'Manage', selected: false },
						{ label: 'Signing keys', selected: false },
					],
					tabsRightAligned: true,
					statusElements: 1,
				});

				// Act 4: a link to ?tab=manage.
				const manageLink = await browser.openPage({ search: '?tab=manage' });
				const manageLinkHeader = await manageLink.workspacesHeader();
				// Assert 4: Manage opens straight away.
				expect(manageLinkHeader.tabs).toEqual([
					{ label: 'Boards & Inbox', selected: false },
					{ label: 'Manage', selected: true },
					{ label: 'Signing keys', selected: false },
				]);
				expect(await manageLink.workspaceLines()).toHaveLength(1);

				// Act 5: the plain page link, on a phone.
				const reopened = await browser.openPage();
				const reopenedText = await reopened.boardsSettledText();
				const phone = await reopened.pageOverflowAt(390, 844);
				const phoneNavigation = await reopened.navigationLabels('Tab navigation');
				const phoneHeader = await reopened.workspacesHeader();
				// Assert 5: Boards & Inbox opens by default, fits the phone, and the tab bar holds the
				// same four destinations.
				expect(reopenedText).toContain('Nothing names you here.');
				expect(phoneHeader.tabs).toEqual([
					{ label: 'Boards & Inbox', selected: true },
					{ label: 'Manage', selected: false },
					{ label: 'Signing keys', selected: false },
				]);
				expect(phoneHeader.headings).toEqual(['Workspaces']);
				expect(phone.scrollWidth).toBeLessThanOrEqual(phone.innerWidth);
				expect(phoneNavigation).toEqual(['Approvals', 'Workspaces', 'People', 'Security']);
			} finally {
				await browser.close();
				await owner.joint.close();
			}
		});
	},
);
