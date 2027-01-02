import type { ReactElement } from 'react';

import { entityChipToneMap, type EntityChipKind } from '../tokens/semantic-tones';
import { Badge, badgeVariants, type BadgeProps } from '../ui/badge';

export type EntityChipProps = Omit<BadgeProps, 'variant' | 'dot'> & {
	readonly kind?: EntityChipKind;
};

export interface EntityChipVariantOptions {
	readonly kind?: EntityChipKind;
	readonly mono?: boolean;
	readonly className?: string | undefined;
}

export function entityChipVariants(options: EntityChipVariantOptions = {}): string {
	const { kind = 'neutral', mono = false, className } = options;
	return badgeVariants({ variant: entityChipToneMap[kind], mono, className });
}

/** Entity/taxonomy chip restricted at compile time to non-status kinds. */
export function EntityChip({ kind = 'neutral', ...props }: EntityChipProps): ReactElement {
	return <Badge variant={entityChipToneMap[kind]} data-sb-chip-family="entity" {...props} />;
}
