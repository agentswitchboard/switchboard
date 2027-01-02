export const SEMANTIC_TONES = [
	'neutral',
	'info',
	'positive',
	'warning',
	'destructive',
	'composer',
] as const;

export type SemanticTone = (typeof SEMANTIC_TONES)[number];

export const STATUS_BADGE_TONES = ['positive', 'destructive', 'warning', 'neutral'] as const;

export type StatusBadgeTone = (typeof STATUS_BADGE_TONES)[number];

export const ENTITY_CHIP_KINDS = ['neutral', 'workspace', 'agent'] as const;

export type EntityChipKind = (typeof ENTITY_CHIP_KINDS)[number];

export const entityChipToneMap: Readonly<Record<EntityChipKind, SemanticTone>> = {
	neutral: 'neutral',
	workspace: 'info',
	agent: 'composer',
};

export const semanticBadgeToneClasses: Readonly<Record<SemanticTone, string>> = {
	neutral: 'border-border-subtle bg-elevated text-muted-foreground',
	info: 'border-primary-border bg-primary-tint text-primary-text',
	positive: 'border-positive-border bg-positive-tint text-positive',
	warning: 'border-warning-border bg-warning-tint text-warning',
	destructive: 'border-destructive-border bg-destructive-tint text-destructive',
	composer: 'border-composer-border bg-composer-tint text-composer',
};

export type LivenessState = 'active' | 'idle' | 'offline' | 'unknown';

export interface LivenessToneSpec {
	readonly tone: 'positive' | 'neutral';
	readonly dot: boolean;
	readonly dotClassName: string;
	readonly label: string;
}

export function resolveLivenessTone(state: LivenessState): LivenessToneSpec {
	switch (state) {
		case 'active':
			return {
				tone: 'positive',
				dot: true,
				dotClassName: 'bg-positive shadow-sm shadow-positive',
				label: 'Active',
			};
		case 'idle':
			return { tone: 'neutral', dot: true, dotClassName: 'bg-faint-foreground', label: 'Idle' };
		case 'offline':
			return {
				tone: 'neutral',
				dot: true,
				dotClassName: 'bg-muted-foreground/50',
				label: 'Offline',
			};
		case 'unknown':
			return {
				tone: 'neutral',
				dot: false,
				dotClassName: 'bg-muted-foreground/50',
				label: 'Status unknown',
			};
		default:
			return state satisfies never;
	}
}
