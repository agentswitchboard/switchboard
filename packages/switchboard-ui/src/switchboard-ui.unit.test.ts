import { createSpecStreamCompiler, type Spec } from '@json-render/core';
import { describe, expect, it } from 'vitest';

import { approvalRequestRecordSchema, formatOptionLifetime } from './approvals/approval-schema';
import { buildTotpQrDataUri } from './auth/totp-qr';
import { ProposalPayloadSchema, switchboardCatalog } from './catalog/switchboard-catalog';
import { buildLocalComposedSpec, matchPromptToLocalIntent } from './composer/local-fast-search';

describe('packages/switchboard-ui', () => {
	it('generates a prompt-cacheable @json-render catalog under Zod v4 jitless', () => {
		const prompt = switchboardCatalog.prompt();
		expect(prompt).toContain('EditableWorkspaceProposal');
		expect(prompt).toContain('ClarifyChoices');
		expect(prompt).toContain('proposal.submitWorkspace');
	});

	it('compiles streamed RFC 6902 JSONL patches into a valid Spec', () => {
		const compiler = createSpecStreamCompiler<Spec>();
		compiler.push('{"op":"add","path":"/root","value":"stack"}\n');
		compiler.push(
			'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"badgeLabel":"Proposal","badgeTone":"composer","title":"Create workspace"},"children":[]}}\n',
		);
		const spec = compiler.getResult();
		expect(spec.root).toBe('stack');
		expect(Object.keys(spec.elements)).toEqual(['stack']);
	});

	it('validates only the closed 3-kind EditableProposal union', () => {
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'createWorkspace',
				name: 'staging',
				description: 'Staging runs',
			}).success,
		).toBe(true);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'deleteAllData',
			}).success,
		).toBe(false);
	});

	it('resolves Tier-0 local fast-search intents without a network call', () => {
		expect(matchPromptToLocalIntent('Create staging workspace')).toBe('propose-workspace');
		expect(matchPromptToLocalIntent('Connect my Mac Studio')).toBe('clarify-machines');
		expect(matchPromptToLocalIntent('What needs approval?')).toBe('show-approvals');

		const spec = buildLocalComposedSpec('propose-workspace', {
			organizationName: 'staging',
			pendingApprovalCount: 2,
		});
		expect(spec.root).toBe('stack');
		expect(spec.elements['proposal']?.type).toBe('EditableWorkspaceProposal');
	});

	it('encodes 1Password-compatible TOTP QR SVG into a data:image/svg+xml URI', () => {
		const uri = buildTotpQrDataUri(
			'otpauth://totp/Switchboard:shravan?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard',
		);
		expect(uri.startsWith('data:image/svg+xml;utf8,')).toBe(true);
		expect(decodeURIComponent(uri)).toContain('<svg');
	});

	it('validates discriminated approval protocol records via Zod schemas', () => {
		const parsed = approvalRequestRecordSchema.safeParse({
			kind: 'providerApproval',
			requestId: 'apr-01a22c',
			workspace: 'staging',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 58m',
			status: 'waiting',
			offer: {
				title: 'Run pnpm build',
				options: [
					{
						id: 1,
						label: 'Allow once',
						effect: 'allow',
						lasts: { kind: 'thisRequest' },
					},
					{
						id: 2,
						label: 'Decline',
						effect: 'decline',
						lasts: { kind: 'thisRequest' },
					},
				],
			},
		});
		expect(parsed.success).toBe(true);
		expect(
			formatOptionLifetime({ kind: 'keptUntilChanged', kept: 'agentRulesFile' }).persistent,
		).toBe(true);
	});
});
