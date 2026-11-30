// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Separator as SeparatorPrimitive } from '@base-ui/react/separator';
import { cn } from 'cn';
import type { ReactElement } from 'react';

export function Separator({
	className,
	orientation = 'horizontal',
	...props
}: SeparatorPrimitive.Props): ReactElement {
	return (
		<SeparatorPrimitive
			data-slot="separator"
			orientation={orientation}
			className={cn(
				'shrink-0 bg-border-subtle',
				orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
				className,
			)}
			{...props}
		/>
	);
}
