// Third-party notices: THIRD_PARTY_NOTICES.md#shadcn-ui (repository root).
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props): ReactElement {
	return (
		<CheckboxPrimitive.Root
			data-slot="checkbox"
			className={cn(
				'peer flex size-4 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-input text-primary-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-checked:border-primary data-checked:bg-primary',
				className,
			)}
			{...props}
		>
			<CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
				<CheckIcon className="size-3 stroke-3" />
			</CheckboxPrimitive.Indicator>
		</CheckboxPrimitive.Root>
	);
}
