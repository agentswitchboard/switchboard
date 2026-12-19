import { cva } from 'class-variance-authority';
import { SearchIcon, XIcon } from 'lucide-react';
import type { ReactElement, Ref } from 'react';

import { Button } from './button';

const searchVariants = cva(
	'flex w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-faint-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25 has-disabled:opacity-50',
	{
		variants: {
			surface: { default: 'bg-input border-border', workbench: 'bg-wb-input border-wb-border' },
			searchSize: { default: 'h-phone-input sm:h-9', compact: 'h-phone-control sm:h-trigger' },
			typography: { default: 'text-sm', 'mono-sm': 'font-mono text-sm sm:text-xs' },
		},
		defaultVariants: { surface: 'default', searchSize: 'default', typography: 'default' },
	},
);

export interface SearchInputProps {
	readonly value: string;
	readonly onValueChange: (value: string) => void;
	readonly placeholder?: string;
	readonly 'aria-label': string;
	readonly surface?: 'default' | 'workbench';
	readonly searchSize?: 'default' | 'compact';
	readonly typography?: 'default' | 'mono-sm';
	readonly clearLabel?: string;
	readonly showClear?: boolean;
	readonly disabled?: boolean;
	readonly id?: string;
	readonly name?: string;
	readonly autoFocus?: boolean;
	readonly ref?: Ref<HTMLInputElement>;
}

export function SearchInput({
	surface = 'default',
	searchSize = 'default',
	typography = 'default',
	clearLabel = 'Clear search',
	showClear = true,
	onValueChange,
	...input
}: SearchInputProps): ReactElement {
	return (
		<label
			data-slot="search-input"
			data-surface={surface}
			className={searchVariants({ surface, searchSize, typography })}
		>
			<SearchIcon aria-hidden="true" className="size-4 shrink-0" />
			<input
				{...input}
				type="search"
				enterKeyHint="search"
				className="min-w-0 flex-1 appearance-none bg-transparent text-foreground outline-none placeholder:text-faint-foreground"
				onChange={(event) => onValueChange(event.currentTarget.value)}
			/>
			{showClear && input.value.length > 0 && !input.disabled ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					phoneHitbox
					aria-label={clearLabel}
					onClick={(event) => {
						event.currentTarget.closest('label')?.querySelector('input')?.focus();
						onValueChange('');
					}}
				>
					<XIcon aria-hidden="true" />
				</Button>
			) : null}
		</label>
	);
}
