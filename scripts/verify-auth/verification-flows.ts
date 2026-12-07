import { authJourneyFiles } from '../../packages/sign-in-test-support/src/test-fixtures/auth-verification-journeys';
import { signInVerificationBaseline } from '../../verification/target-baseline';
import type { TestSelection } from './verification-decisions';

export const defaultFlowIds = [
	'passkey-sign-in',
	'organizations',
	'cli-sign-in',
	'agents',
	'machine-login',
] as const;
export const flowIds = [...defaultFlowIds, 'people'] as const;
export type FlowId = (typeof flowIds)[number];
const source = 'packages/sign-in-test-support/src/';
const hostFile = (name: string): string => `${source}${name}.host.e2e.test.ts`;
type JourneyHost = 'node' | 'cloudflare';
const nativeBrowserFile = hostFile('sign-in-native-browser');
const organizationBrowserFile = hostFile('people-organization-browser');
const chooserTitle =
	'people: real Chrome switches twice, completes the original native CLI, and reads back lost and refused switch replies';
const peopleTitle =
	'people: real Chrome keeps the latest checked lookup and list page in a read-only accessible people page';
const gestureTitle =
	'people: real Chrome Enter submits the keyboard-focused native form without waiting for navigation';
const peopleRecordFaultFile = hostFile('people-record-faults');
const workerdOnlyPeopleLimit =
	'people: the service page real Miniflare binding refuses within 601 requests without a write, and another address still passes';

function selectBrowserRows(file: string, names: readonly string[]): TestSelection {
	return {
		files: [file],
		pattern: names.map((name) => `^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`).join('|'),
		minimumPassed: names.length,
		requiredNames: names,
	};
}

export interface Flow {
	readonly id: FlowId;
	readonly behavior: string;
	readonly adoptedSource: string;
	readonly minimumCommit: string;
	readonly selections: (host: JourneyHost) => readonly TestSelection[];
}
export const flows: readonly Flow[] = [
	{
		id: 'passkey-sign-in',
		minimumCommit: signInVerificationBaseline,
		behavior:
			'User-verified passkey sign-in; failures leave no session; removed members cannot insert one.',
		adoptedSource: 'B1-B Specification S1–S12 / Verification V1–V9',
		selections: (host) => [
			selectBrowserRows(nativeBrowserFile, [
				`passkey journey on ${host}`,
				`passkey no-user-verification on ${host}`,
				`passkey script-failure on ${host}`,
			]),
			{
				files: [hostFile('people-passkey-sign-in')],
				requiredNames: [
					'people: a user-verified sign-in is born confirmed, releases no body token, and its 15-minute window expires',
					'people: a removed member cannot sign in with their registered user-verified passkey',
					'people: an unavailable sign-in audit write refuses the confirmed session and cleans it up',
				],
			},
		],
	},
	{
		id: 'organizations',
		behavior:
			'Choose and switch organization, continue CLI sign-in, and read People without cross-organization disclosure.',
		adoptedSource: 'B1-C Specification S1–S10, S13 / Verification V1–V6',
		minimumCommit: signInVerificationBaseline,
		selections: (host) => [
			selectBrowserRows(organizationBrowserFile, [
				`${chooserTitle} on ${host}`,
				`${peopleTitle} on ${host}`,
			]),
			{
				files: [
					'people-organizations',
					'people-membership-lookup',
					'people-organization-list',
					'people-organization-context',
				].map(hostFile),
				requiredNames: [
					'people: lookup discards real held facts after the owners session is permission-lost',
					'people: people-list discards the real held member page after the owners session is permission-lost',
					'people: self-context needs no old second-factor confirmation and never refreshes it or the session',
					'people: member permissions, owner removal and unoffered routes refuse without changing authority',
				],
			},
		],
	},
	{
		id: 'people',
		behavior:
			'People sign-in and organization operations preserve checked reads and audit records, including when record writes fail.',
		adoptedSource: 'B1-B and B1-C People host journey and permanent People record-fault cases',
		minimumCommit: signInVerificationBaseline,
		selections: (host) => [
			selectBrowserRows(organizationBrowserFile, [
				`${chooserTitle} on ${host}`,
				`${peopleTitle} on ${host}`,
				gestureTitle,
			]),
			{
				files: authJourneyFiles('people').filter(
					(file) => file !== organizationBrowserFile && file !== peopleRecordFaultFile,
				),
				pattern: 'people:',
				allowedSkips: host === 'node' ? [workerdOnlyPeopleLimit] : [],
			},
			{
				files: [peopleRecordFaultFile],
				pattern: 'people:',
				minimumPassed: 9,
			},
		],
	},
	{
		id: 'cli-sign-in',
		minimumCommit: signInVerificationBaseline,
		behavior:
			'Native owner authorization completes through the delivered CLI; stable click and keyboard activation work.',
		adoptedSource: 'packages/sign-in-owner-cli/README.md#fleet-commands; B1-B S10 / V8',
		selections: (host) => [
			selectBrowserRows(nativeBrowserFile, [
				`F native Better Auth factor and owner pages on ${host}`,
				`passkey cli-login on ${host}`,
			]),
			selectBrowserRows(organizationBrowserFile, [gestureTitle]),
			{
				files: ['native-cli-keyboard-activation', 'native-browser-click'].map(hostFile),
				requiredNames: [
					'rejects a stale click point when a late layout shift moves the selected control',
					'dispatches real native input to a stable selected control',
					'activates the same Continue button after a lower sibling moves it between focus and native Enter',
				],
			},
			{
				files: authJourneyFiles('bootstrap'),
				pattern: 'bootstrap:',
				requiredNames: [
					"bootstrap: refuses 'a verified non-owner' first arrival before admitting the configured owner",
					"bootstrap: refuses 'an unverified configured owner' first arrival before admitting the configured owner",
					'S1 real agent issuer through the Gateway bootstrap: native S256 loopback creates the fixed owner client once with real owner cookie and audit',
				],
			},
		],
	},
	{
		id: 'agents',
		minimumCommit: signInVerificationBaseline,
		behavior:
			'An owner registers an agent and its workspace-bound credentials authorize only the intended workspace.',
		adoptedSource: 'B1-A S11 / V10',
		selections: () => [
			{
				files: authJourneyFiles('agent'),
				pattern: 'agent:',
				requiredNames: [
					'S1 real agent issuer through the Gateway agent: real HTTP registration, token and JWKS authorize exactly one O1 effect and zero O2 effects',
					'agent: delivered owner CLI registers, links, removes one workspace and retires without printing a credential',
					'agent: a real O2 W3 token dispatches exactly once under W3 credentials and never at W1 or W2',
				],
			},
		],
	},
	{
		id: 'machine-login',
		minimumCommit: '005e13034db88501c9129538c32a8802b0cab616',
		behavior:
			'Device login exercises browser step-up and denial. HTTP refresh cases and stateful Hegel sequences exercise rotation, replay, faults and revocation on workerd with D1 and Node with SQLite.',
		adoptedSource:
			'docs/specs/2026-12-02-machine-refresh-resilience.md; packages/sign-in-core/src/machine-login/machine-login-contracts.ts',
		selections: () => [
			{
				files: [hostFile('machine-device-login')],
				requiredNames: [
					'matches device-login replay fixtures while approving one machine ID and releasing one redemption',
				],
			},
			{
				files: [hostFile('machine-refresh-resilience')],
				requiredNames: [
					'V1 tolerates Central two seconds ahead during device redemption and rotation',
					'V2 preserves the active token on clock, signing and atomic write failures',
					'V2 preserves the active token when the enrollment classification read fails',
					'V3 returns the committed successor and signs a fresh JWT after the Router’s 30-second timeout',
					'V4 converges two overlapping refreshes onto one active successor',
					'V5a wipes the family when the predecessor is reused after five minutes',
					'V5b wipes the family when a predecessor is replayed after its successor was spent',
					'V5c honors Central’s enrollmentNotActive refusal for active and replayed credentials',
					'V5c honors Central’s superseded refusal for active and replayed credentials',
					'V5c honors Central’s idleExpired refusal for active and replayed credentials',
					'V6 issues hour-long machine tokens and retains the person and agent lifetimes',
				],
			},
			{
				files: [hostFile('machine-refresh-resilience.hegel')],
				requiredNames: ['preserves machine refresh resilience across generated lifecycles'],
			},
		],
	},
];
