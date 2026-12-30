import { Popover } from '@base-ui/react/popover';
import { cn } from 'cn';
import { CheckIcon, ChevronDownIcon, XIcon } from 'lucide-react';
import { useState, type ReactElement, type ReactNode, type Ref } from 'react';

import { Button } from './button';
import { SearchInput } from './search-input';

export interface FilterBarProps {
	readonly primary: ReactNode;
	readonly controls?: ReactNode;
	readonly chips?: ReactNode;
	readonly sticky?: boolean;
}

export function FilterBar({
	primary,
	controls,
	chips,
	sticky = true,
}: FilterBarProps): ReactElement {
	return (
		<div
			data-slot="filter-bar"
			className={
				sticky
					? 'sticky sb-sticky-under-phone-topbar z-20 -mx-1 bg-background/90 px-1 pt-2 backdrop-blur-md'
					: undefined
			}
		>
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
				{primary}
				{controls !== undefined && controls !== null ? (
					<div className="ml-auto min-w-0 max-w-full">{controls}</div>
				) : null}
			</div>
			{chips !== undefined && chips !== null ? (
				<div
					data-slot="filter-bar-chips"
					className="flex min-w-0 flex-wrap items-center justify-end gap-2 py-2.5"
				>
					{chips}
				</div>
			) : null}
		</div>
	);
}

export interface FilterPickerOption {
	readonly value: string;
	readonly label: string;
	readonly count?: number;
}

export interface FilterPickerProps {
	readonly label: string;
	readonly icon?: ReactNode;
	readonly value: string;
	readonly options: readonly FilterPickerOption[];
	readonly onValueChange: (value: string) => void;
	readonly searchable?: boolean;
	readonly searchPlaceholder?: string;
	readonly ariaLabel?: string;
	readonly align?: 'start' | 'end' | undefined;
	readonly triggerWidth?: 'compact' | 'wide' | undefined;
	readonly ref?: Ref<HTMLButtonElement>;
}

export function FilterPicker({ ref, ...props }: FilterPickerProps): ReactElement {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const searchable = props.searchable ?? props.options.length > 4;
	const searchPlaceholder = props.searchPlaceholder ?? `Filter ${props.label.toLowerCase()}…`;
	const normalizedQuery = searchable ? query.trim().toLowerCase() : '';
	const visibleOptions = props.options.filter((option) =>
		option.label.toLowerCase().includes(normalizedQuery),
	);

	const align = props.align ?? 'end';
	const triggerWidthClass = props.triggerWidth === 'wide' ? 'max-w-72' : 'max-w-32';

	return (
		<Popover.Root
			open={open}
			onOpenChange={(nextOpen): void => {
				setOpen(nextOpen);
				if (nextOpen) setQuery('');
			}}
		>
			<Popover.Trigger
				ref={ref}
				aria-label={props.ariaLabel}
				render={<Button variant="outline" size="xs" />}
			>
				{props.icon}
				<span className={cn('truncate', triggerWidthClass)}>{props.label}</span>
				<ChevronDownIcon aria-hidden="true" />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align={align} sideOffset={4} className="z-50">
					<Popover.Popup className="filter-picker-popup flex min-w-56 flex-col gap-1 rounded-lg border border-border bg-popover p-1.5 shadow-xl">
						<Popover.Title className="sr-only">{props.ariaLabel ?? props.label}</Popover.Title>
						{searchable ? (
							<SearchInput
								showClear={false}
								searchSize="compact"
								aria-label={searchPlaceholder}
								placeholder={searchPlaceholder}
								value={query}
								onValueChange={setQuery}
							/>
						) : null}
						<div className="max-h-60 overflow-y-auto">
							{visibleOptions.map((option) => {
								const selected = option.value === props.value;
								return (
									<Popover.Close
										key={option.value}
										aria-label={
											option.count === undefined
												? option.label
												: `${option.label} (${String(option.count)})`
										}
										aria-pressed={selected}
										className={cn(
											'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 transition-colors duration-100 active:bg-control-active text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
											selected
												? 'bg-primary/15 text-foreground'
												: 'text-muted-foreground hover:bg-accent hover:text-foreground',
										)}
										onClick={(): void => {
											props.onValueChange(option.value);
										}}
									>
										<span className="min-w-0 truncate" title={option.label}>
											{option.label}
										</span>
										<span className="flex shrink-0 items-center gap-2 text-faint-foreground tabular-nums">
											{option.count}
											<CheckIcon
												aria-hidden="true"
												className={cn('size-3.5 text-primary-text', !selected && 'invisible')}
											/>
										</span>
									</Popover.Close>
								);
							})}
							{visibleOptions.length === 0 ? (
								<p role="status" className="px-2 py-1.5 text-xs text-faint-foreground">
									No matching options
								</p>
							) : null}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

export interface FilterChipProps {
	readonly label: string;
	readonly value: string;
	readonly onClear: () => void;
}

export function FilterChip({ label, value, onClear }: FilterChipProps): ReactElement {
	return (
		<span
			data-slot="filter-chip"
			className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-primary/35 bg-primary/12 px-2.5 py-0.5 text-xs"
		>
			<span>{label}:</span>
			<span className="min-w-0 truncate font-medium" title={value}>
				{value}
			</span>
			<button
				type="button"
				aria-label={`Clear ${label} filter`}
				className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground outline-none transition duration-100 active:bg-primary/25 active:scale-95 motion-reduce:active:scale-100 hover:bg-primary/15 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				onClick={onClear}
			>
				<XIcon aria-hidden="true" className="size-3.5" />
			</button>
		</span>
	);
}
