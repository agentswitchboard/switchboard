import {
	createSwitchboardViewStreamAssembler,
	serializeSwitchboardViewToFrames,
	SwitchboardStreamFrameSchema,
	validateSwitchboardComposedView,
	type SwitchboardComposedView,
	type SwitchboardProgressiveView,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	consumeComposerNdjsonStream,
	createValidatedNdjsonStreamCompiler,
} from '@agent-collaboration/switchboard-auth-ui/composer';
import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

const hegelSettings = {
	testCases: 200,
	seed: 20261204,
	derandomize: true,
	database: hegel.Database.disabled,
};

const VALID_SAMPLE_VIEWS: readonly SwitchboardComposedView[] = [
	{
		mode: 'show',
		title: 'Workspaces "staging" 🚀',
		subtitle: 'Line 1\nLine 2',
		sections: [
			{
				kind: 'dataTable',
				title: '日本語 Table',
				columns: ['Name', 'ID'],
				rows: [['staging "alpha"', 'ws-1']],
				emptyMessage: 'None',
			},
			{
				kind: 'statusNotice',
				tone: 'info',
				title: 'Café \\ status',
				detail: 'All good 🔐',
			},
		],
	},
	{
		mode: 'clarify',
		title: 'Choose next step',
		subtitle: null,
		clarify: {
			kind: 'clarifyChoices',
			question: 'Which area?',
			choices: [
				{
					targetKind: 'approval',
					targetTitle: 'Pending approvals',
					targetSubtitle: null,
					actionLabel: 'Show',
					destructive: false,
					refinedPrompt: 'Show pending approvals',
				},
				{
					targetKind: 'workspace',
					targetTitle: '"qa" workspace 🚀',
					targetSubtitle: 'Café \\ nightly\nruns',
					actionLabel: 'Create',
					destructive: false,
					refinedPrompt: 'Create workspace qa',
				},
				{
					targetKind: 'passkey',
					targetTitle: 'YubiKey 日本語',
					targetSubtitle: 'pk-1',
					actionLabel: 'Remove',
					destructive: true,
					refinedPrompt: 'Remove passkey pk-1',
				},
			],
		},
	},
	{
		mode: 'propose',
		title: 'Create workspace qa',
		subtitle: 'Review before creating',
		proposal: {
			kind: 'editableProposal',
			payload: {
				proposalKind: 'createWorkspace',
				name: 'qa-runners',
				description: 'Automated "nightly"\ntests 🚀',
			},
			advisoryTitle: 'Create workspace qa-runners',
			confirmLabel: 'Create workspace',
		},
	},
	{
		mode: 'detail-drawer',
		title: 'Passkey: YubiKey 🔐',
		subtitle: 'Read-only inspection',
		size: 'md',
		sections: [
			{
				kind: 'keyValueList',
				title: 'Metadata',
				items: [
					{ label: 'Label', value: 'YubiKey "Primary"', monospace: false },
					{ label: 'Passkey ID', value: 'pk-1', monospace: true },
				],
			},
			{
				kind: 'timelineList',
				title: 'Events',
				entries: [
					{
						timestamp: '2m ago',
						label: 'Verified sign-in',
						detail: 'Chromium\nmacOS',
						tone: 'info',
					},
				],
			},
		],
		escalateProposal: {
			kind: 'editableProposal',
			payload: { proposalKind: 'removePasskey', passkeyId: 'pk-1' },
			advisoryTitle: 'Remove passkey YubiKey',
			confirmLabel: 'Remove passkey',
		},
	},
];

describe('Tier 2 Hegel PBT: production Switchboard stream assembler invariants (P1-7)', () => {
	it('round-trips all 4 production modes across arbitrary UTF-8 byte splits and never leaks actionable proposals/escalations in progressive partials', async () => {
		const encoder = new TextEncoder();
		for (const view of VALID_SAMPLE_VIEWS) {
			const frames = serializeSwitchboardViewToFrames(view);
			const ndjsonBytes = encoder.encode(
				`${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`,
			);

			for (const chunkSize of [1, 3, 19, ndjsonBytes.byteLength]) {
				const partials: SwitchboardProgressiveView[] = [];
				async function* chunkedBytes(): AsyncGenerator<Uint8Array> {
					for (let offset = 0; offset < ndjsonBytes.byteLength; offset += chunkSize) {
						yield ndjsonBytes.slice(offset, offset + chunkSize);
					}
				}

				const result = await consumeComposerNdjsonStream({
					stream: chunkedBytes(),
					frameSchema: SwitchboardStreamFrameSchema,
					createAssembler: createSwitchboardViewStreamAssembler,
					validateView: validateSwitchboardComposedView,
					onProgress: (partial) => {
						partials.push(partial);
					},
				});

				expect(result.kind).toBe('complete');
				if (result.kind === 'complete') {
					expect(result.view).toEqual(view);
				}

				// Progressive partials are strictly read-only (`show` or `detail-drawer` with `escalateProposal: null`).
				for (const partial of partials) {
					expect(partial.mode === 'show' || partial.mode === 'detail-drawer').toBe(true);
					if (partial.mode === 'detail-drawer') {
						expect(partial.escalateProposal).toBeNull();
					}
				}
				if (view.mode === 'propose' || view.mode === 'clarify') {
					expect(partials).toHaveLength(0);
				}
				if (view.mode === 'detail-drawer') {
					// Frame 1 opens header-only loading state before sections arrive.
					expect(partials[0]?.sections).toHaveLength(0);
				}
			}
		}
	});

	it('rejects malformed, duplicate, reordered, escalate-before-section, section-after-escalate, and truncated production frames across random splits', () => {
		hegel.test((tc) => {
			const corruption = tc.draw(
				generators.sampledFrom([
					'section-before-root',
					'duplicate-root',
					'escalate-before-section',
					'section-after-escalate',
					'duplicate-escalate',
					'escalate-in-show',
					'frame-after-done',
					'truncated-no-done',
					'duplicate-json-key',
					'trailing-prose',
					'unknown-section-kind',
					'proposal-in-show',
				] as const),
			);

			const noticeFrame = JSON.stringify({
				type: 'section',
				section: { kind: 'statusNotice', tone: 'info', title: 'Hi', detail: 'Detail' },
			});
			const escalateFrame = JSON.stringify({
				type: 'escalate',
				proposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'removePasskey', passkeyId: 'pk-1' },
					advisoryTitle: 'Remove passkey',
					confirmLabel: 'Remove passkey',
				},
			});
			const drawerRoot = JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'Inspect passkey',
				subtitle: null,
				size: 'md',
			});
			const showRoot = JSON.stringify({
				type: 'root',
				mode: 'show',
				title: 'Approvals',
				subtitle: null,
				size: null,
			});
			const doneFrame = JSON.stringify({ type: 'done' });

			const lines: string[] = [];
			switch (corruption) {
				case 'section-before-root':
					lines.push(noticeFrame, showRoot, doneFrame);
					break;
				case 'duplicate-root':
					lines.push(showRoot, showRoot, noticeFrame, doneFrame);
					break;
				case 'escalate-before-section':
					lines.push(drawerRoot, escalateFrame, noticeFrame, doneFrame);
					break;
				case 'section-after-escalate':
					lines.push(drawerRoot, noticeFrame, escalateFrame, noticeFrame, doneFrame);
					break;
				case 'duplicate-escalate':
					lines.push(drawerRoot, noticeFrame, escalateFrame, escalateFrame, doneFrame);
					break;
				case 'escalate-in-show':
					lines.push(showRoot, noticeFrame, escalateFrame, doneFrame);
					break;
				case 'frame-after-done':
					lines.push(showRoot, noticeFrame, doneFrame, noticeFrame);
					break;
				case 'truncated-no-done':
					lines.push(drawerRoot, noticeFrame);
					break;
				case 'duplicate-json-key':
					lines.push(
						'{"type":"root","mode":"show","title":"A","title":"B","subtitle":null,"size":null}',
						noticeFrame,
						doneFrame,
					);
					break;
				case 'trailing-prose':
					lines.push(showRoot, noticeFrame, 'Here is your view!');
					break;
				case 'unknown-section-kind':
					lines.push(
						showRoot,
						JSON.stringify({ type: 'section', section: { kind: 'rawHtml', html: '<img/>' } }),
						doneFrame,
					);
					break;
				case 'proposal-in-show':
					lines.push(
						showRoot,
						JSON.stringify({
							type: 'section',
							section: {
								kind: 'editableProposal',
								payload: { proposalKind: 'createWorkspace', name: 'x', description: '' },
								advisoryTitle: 'X',
								confirmLabel: 'Create',
							},
						}),
						doneFrame,
					);
					break;
			}

			const payload = `${lines.join('\n')}\n`;
			const splitAt = tc.draw(
				generators.integers({ minValue: 1, maxValue: Math.max(1, payload.length - 1) }),
			);
			const compiler = createValidatedNdjsonStreamCompiler({
				frameSchema: SwitchboardStreamFrameSchema,
				createAssembler: createSwitchboardViewStreamAssembler,
			});
			const first = compiler.pushChunk(payload.slice(0, splitAt));
			if (!first.ok) {
				expect(first.error.retryable).toBe(true);
				return;
			}
			const second = compiler.pushChunk(payload.slice(splitAt));
			if (!second.ok) {
				expect(second.error.retryable).toBe(true);
				return;
			}
			const finished = compiler.finish(validateSwitchboardComposedView);
			expect(finished.kind).toBe('error');
			if (finished.kind === 'error') {
				expect(finished.error.retryable).toBe(true);
			}
		}, hegelSettings);
	});
});
