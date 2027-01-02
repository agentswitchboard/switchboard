import type { ReactElement } from 'react';

import type { StatusBadgeTone } from '../tokens/semantic-tones';
import { Badge, type BadgeProps } from '../ui/badge';

export type StatusBadgeProps = Omit<BadgeProps, 'variant'> & {
	readonly tone?: StatusBadgeTone;
};

/** Status/outcome/attention chip restricted at compile time to semantic status tones. */
export function StatusBadge({ tone = 'neutral', ...props }: StatusBadgeProps): ReactElement {
	return <Badge variant={tone} data-sb-chip-family="status" {...props} />;
}
