import { expect, it } from 'vitest';

import { SEMANTIC_TONES, resolveLivenessTone, semanticBadgeToneClasses } from './semantic-tones';

it('reserves primary blue for info and green for active presence', (): void => {
	expect(SEMANTIC_TONES).toEqual([
		'neutral',
		'info',
		'positive',
		'warning',
		'destructive',
		'composer',
	]);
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
