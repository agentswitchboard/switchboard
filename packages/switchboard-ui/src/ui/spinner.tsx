// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { cn } from 'cn';
import { Loader2Icon } from 'lucide-react';
import type { ComponentProps, ReactElement } from 'react';

export function Spinner({ className, ...props }: ComponentProps<'svg'>): ReactElement {
	return (
		<Loader2Icon
			role="status"
			aria-label="Loading"
			className={cn('size-4 animate-spin', className)}
			{...props}
		/>
	);
}
