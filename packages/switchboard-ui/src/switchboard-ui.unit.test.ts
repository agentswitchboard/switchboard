import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSpecStreamCompiler, type Spec } from '@json-render/core';
import { describe, expect, it } from 'vitest';

import { approvalRequestRecordSchema, formatOptionLifetime } from './approvals/approval-schema';
import { buildTotpQrDataUri } from './auth/totp-qr';
import {
	ProposalPayloadSchema,
	switchboardCatalog,
	validateSwitchboardSpec,
} from './catalog/switchboard-catalog';
import {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	type LocalComposerIntent,
} from './composer/local-fast-search';

const themeCssPath = join(dirname(fileURLToPath(import.meta.url)), 'tokens/theme.css');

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

	it('accepts a machine-less Switchboard bot origin and abort decisions, but never a machine session without a machine', () => {
		const unprovenCall = {
			kind: 'unprovenCall',
			requestId: 'unp-01',
			workspace: 'staging',
			expiresLabel: 'Expires in 14m',
			status: 'aborted',
			decision: 'abort',
			offer: { operation: { kind: 'endSessionForGood', sessionId: 'ses-1' } },
		};

		expect(
			approvalRequestRecordSchema.safeParse({
				...unprovenCall,
				originKind: 'switchboard_bot',
				machineId: null,
			}).success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({ ...unprovenCall, machineId: 'mac-studio-01' })
				.success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({ ...unprovenCall, machineId: null }).success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({
				...unprovenCall,
				originKind: 'machine_session',
				machineId: null,
			}).success,
		).toBe(false);
	});
});

describe('E2 validateSwitchboardSpec pre-mount gate', () => {
	it.each<LocalComposerIntent>(['show-approvals', 'propose-workspace', 'clarify-machines'])(
		'accepts the locally composed %s spec',
		(intent) => {
			const spec = buildLocalComposedSpec(intent, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
			});
			expect(validateSwitchboardSpec(spec)).toEqual({ kind: 'valid', spec });
		},
	);

	it.each<readonly [string, unknown]>([
		[
			'an out-of-catalog enum prop',
			{
				root: 'notice',
				elements: {
					notice: {
						type: 'StatusNotice',
						props: { tone: 'invalid', title: 'T', detail: 'D' },
						children: [],
					},
				},
			},
		],
		[
			'an unknown prop key',
			{
				root: 'notice',
				elements: {
					notice: {
						type: 'StatusNotice',
						props: { tone: 'info', title: 'T', detail: 'D', html: '<img onerror>' },
					},
				},
			},
		],
		[
			'an unregistered component',
			{ root: 'raw', elements: { raw: { type: 'RawHtml', props: {} } } },
		],
		[
			'a root that names no element',
			{
				root: 'missing',
				elements: {
					notice: { type: 'StatusNotice', props: { tone: 'info', title: 'T', detail: 'D' } },
				},
			},
		],
		[
			'an unregistered action name',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { badgeLabel: 'B', badgeTone: 'accent', title: 'T' },
						on: { close: { action: 'system.deleteEverything' } },
					},
				},
			},
		],
		[
			'catalog action params that fail their schema',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { badgeLabel: 'B', badgeTone: 'accent', title: 'T' },
						on: { close: { action: 'navigation.open', params: { destination: 'billing' } } },
					},
				},
			},
		],
		[
			'a watch binding to an unregistered action',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { badgeLabel: 'B', badgeTone: 'accent', title: 'T' },
						watch: { '/anything': { action: 'system.exfiltrate' } },
					},
				},
			},
		],
	])('rejects %s', (_label, candidate) => {
		expect(validateSwitchboardSpec(candidate).kind).toBe('rejected');
	});
});

type RgbChannels = readonly [number, number, number];

interface ParsedColor {
	readonly rgb: RgbChannels;
	readonly alpha: number;
}

function parseThemeTokens(css: string): ReadonlyMap<string, string> {
	const rootBlock = /:root,\s*\.dark\s*\{([\s\S]*?)\n\}/u.exec(css)?.[1];
	if (rootBlock === undefined) {
		throw new Error('theme.css has no `:root, .dark` token block');
	}
	const tokens = new Map<string, string>();
	for (const match of rootBlock.matchAll(/(--sb-[\w-]+):\s*([^;]+);/gu)) {
		const [, name, value] = match;
		if (name !== undefined && value !== undefined) {
			tokens.set(name, value.trim().toLowerCase());
		}
	}
	return tokens;
}

function parseColor(value: string): ParsedColor {
	const hex = /^#([0-9a-f]{6})$/u.exec(value)?.[1];
	if (hex !== undefined) {
		return {
			rgb: [
				Number.parseInt(hex.slice(0, 2), 16),
				Number.parseInt(hex.slice(2, 4), 16),
				Number.parseInt(hex.slice(4, 6), 16),
			],
			alpha: 1,
		};
	}
	const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/u.exec(value);
	if (rgba !== null) {
		return {
			rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])],
			alpha: Number(rgba[4]),
		};
	}
	throw new Error(`Unsupported color value: ${value}`);
}

/** Paints a possibly translucent color over an opaque one, as the browser does. */
function compositeOver(top: ParsedColor, bottom: RgbChannels): RgbChannels {
	return [
		top.rgb[0] * top.alpha + bottom[0] * (1 - top.alpha),
		top.rgb[1] * top.alpha + bottom[1] * (1 - top.alpha),
		top.rgb[2] * top.alpha + bottom[2] * (1 - top.alpha),
	];
}

/** WCAG 2.1 relative luminance. */
function relativeLuminance(rgb: RgbChannels): number {
	const [red, green, blue] = rgb.map((channel) => {
		const srgb = channel / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

function contrastRatio(foreground: RgbChannels, background: RgbChannels): number {
	const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
	const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
	return (lighter + 0.05) / (darker + 0.05);
}

const OPAQUE_SURFACE_TOKENS = [
	'--sb-bg-harness',
	'--sb-bg-rail',
	'--sb-bg-canvas',
	'--sb-bg-surface',
	'--sb-bg-elevated',
	'--sb-bg-input',
	'--sb-bg-muted',
] as const;
const CONTROL_SURFACE_TOKENS = ['--sb-control-hover', '--sb-control-active'] as const;

/** Foreground token, background token, and optional translucent tint layer between them. */
interface ContrastPair {
	readonly foreground: string;
	readonly surface: string;
	readonly tint?: string;
}

const TEXT_CONTRAST_PAIRS: readonly ContrastPair[] = [
	...[...OPAQUE_SURFACE_TOKENS, ...CONTROL_SURFACE_TOKENS].flatMap((surface): ContrastPair[] => [
		{ foreground: '--sb-text-primary', surface },
		{ foreground: '--sb-text-secondary', surface },
	]),
	// Faint text is never placed on control-hover/control-active surfaces.
	...OPAQUE_SURFACE_TOKENS.map((surface): ContrastPair => ({
		foreground: '--sb-text-faint',
		surface,
	})),
	{ foreground: '--sb-primary-foreground', surface: '--sb-primary' },
	{ foreground: '--sb-danger-foreground', surface: '--sb-danger-solid' },
	...(['--sb-bg-surface', '--sb-bg-elevated'] as const).flatMap((surface): ContrastPair[] => [
		{ foreground: '--sb-primary-text', surface, tint: '--sb-primary-tint' },
		{ foreground: '--sb-positive', surface, tint: '--sb-positive-tint' },
		{ foreground: '--sb-warning', surface, tint: '--sb-warning-tint' },
		{ foreground: '--sb-danger', surface, tint: '--sb-danger-tint' },
		{ foreground: '--sb-mauve', surface, tint: '--sb-mauve-tint' },
	]),
];

describe('V1 design tokens and WCAG AA contrast (R1)', () => {
	const css = readFileSync(themeCssPath, 'utf8');
	const tokens = parseThemeTokens(css);

	function readToken(name: string): string {
		const value = tokens.get(name);
		if (value === undefined) {
			throw new Error(`theme.css does not define ${name}`);
		}
		return value;
	}

	it('pins the canonical Agent Studio surface ramp and never the retired #282c34 surface', () => {
		expect(readToken('--sb-bg-rail')).toBe('#191b1f');
		expect(readToken('--sb-bg-canvas')).toBe('#1c2026');
		expect(readToken('--sb-bg-surface')).toBe('#20242a');
		expect(readToken('--sb-bg-elevated')).toBe('#242932');
		expect(readToken('--sb-bg-input')).toBe('#14181e');
		expect(readToken('--sb-primary')).toBe('#409cff');
		expect(css.toLowerCase()).not.toContain('#282c34');
	});

	it('computes WCAG contrast correctly for the reference pair (white on black is 21:1)', () => {
		expect(contrastRatio([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
	});

	it.each(TEXT_CONTRAST_PAIRS)(
		'$foreground on $surface (tint $tint) meets 4.5:1',
		({ foreground, surface, tint }) => {
			const surfaceRgb = parseColor(readToken(surface)).rgb;
			const backgroundRgb =
				tint === undefined ? surfaceRgb : compositeOver(parseColor(readToken(tint)), surfaceRgb);
			const foregroundRgb = compositeOver(parseColor(readToken(foreground)), backgroundRgb);
			expect(contrastRatio(foregroundRgb, backgroundRgb)).toBeGreaterThanOrEqual(4.5);
		},
	);
});
