import { expect, it } from 'vitest';

import {
	ENTITY_CHIP_KINDS,
	SEMANTIC_TONES,
	STATUS_BADGE_TONES,
	entityChipToneMap,
	resolveLivenessTone,
	semanticBadgeToneClasses,
} from './semantic-tones';

it('reserves primary blue for info and green for active presence', (): void => {
	expect(SEMANTIC_TONES).toEqual([
		'neutral',
		'info',
		'positive',
		'warning',
		'destructive',
		'composer',
	]);
	expect(STATUS_BADGE_TONES).toEqual(['positive', 'destructive', 'warning', 'neutral']);
	expect(ENTITY_CHIP_KINDS).toEqual(['neutral', 'workspace', 'agent']);
	expect(ENTITY_CHIP_KINDS).not.toContain('positive');
	expect(ENTITY_CHIP_KINDS).not.toContain('destructive');
	expect(entityChipToneMap).toEqual({
		neutral: 'neutral',
		workspace: 'info',
		agent: 'composer',
	});
	expect(semanticBadgeToneClasses.info).toBe(
		'border-primary-border bg-primary-tint text-primary-text',
	);
	expect(resolveLivenessTone('active')).toEqual({
		tone: 'positive',
		dot: true,
		dotClassName: 'bg-positive shadow-sm shadow-positive',
		label: 'Active',
	});
	expect(resolveLivenessTone('idle')).toEqual({
		tone: 'neutral',
		dot: true,
		dotClassName: 'bg-faint-foreground',
		label: 'Idle',
	});
	expect(resolveLivenessTone('offline')).toEqual({
		tone: 'neutral',
		dot: true,
		dotClassName: 'bg-muted-foreground/50',
		label: 'Offline',
	});
	expect(resolveLivenessTone('unknown')).toEqual({
		tone: 'neutral',
		dot: false,
		dotClassName: 'bg-muted-foreground/50',
		label: 'Status unknown',
	});
});
