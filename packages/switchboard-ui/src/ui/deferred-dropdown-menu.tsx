import { cn } from 'cn';
import {
	createContext,
	useMemo,
	useId,
	useContext,
	useState,
	Suspense,
	use,
	type ComponentProps,
	type ReactElement,
	type ReactNode,
} from 'react';

import { ChunkErrorBoundary } from '../primitives/chunk-error-boundary';
import type { DropdownMenuTriggerProps } from './dropdown-menu';
import { dropdownMenuTriggerVariants } from './menu-trigger-variants';

type Menu = typeof import('./dropdown-menu');
let modulePromise: Promise<Menu> | undefined;
function loadMenu(): Promise<Menu> {
	return (modulePromise ??= import('./dropdown-menu'));
}
function warmMenu(): void {
	void loadMenu().catch(() => {
		modulePromise = undefined;
	});
}
interface MenuActivation {
	readonly id: string;
	readonly anchor: HTMLButtonElement | null;
	readonly setAnchor: (trigger: HTMLButtonElement | null) => void;
}
const Activation = createContext<MenuActivation | null>(null);
function useActivation(): MenuActivation {
	const activation = useContext(Activation);
	if (!activation) throw new Error('Missing dropdown root');
	return activation;
}
export function DropdownMenu({ children }: { readonly children: ReactNode }): ReactElement {
	const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
	const id = useId();
	const value = useMemo(() => ({ anchor, setAnchor, id }), [anchor, id]);
	return <Activation.Provider value={value}>{children}</Activation.Provider>;
}
type TriggerProps = ComponentProps<'button'> &
	Pick<DropdownMenuTriggerProps, 'variant'> & {
		/** Gives the trigger the 44px phone tap area around its own box. */
		readonly phoneHitbox?: boolean;
	};
export function DropdownMenuTrigger({
	variant,
	phoneHitbox = false,
	...props
}: TriggerProps): ReactElement {
	const { anchor, setAnchor, id } = useActivation();
	return (
		<button
			type="button"
			data-slot="dropdown-menu-trigger"
			aria-haspopup="menu"
			aria-expanded={!!anchor}
			aria-controls={anchor ? id : undefined}
			data-popup-open={anchor ? '' : undefined}
			{...props}
			className={cn(dropdownMenuTriggerVariants({ variant }), phoneHitbox && 'sb-phone-hitbox')}
			onFocus={(event) => {
				props.onFocus?.(event);
				warmMenu();
			}}
			onPointerEnter={(event) => {
				props.onPointerEnter?.(event);
				warmMenu();
			}}
			onKeyDown={(event) => {
				props.onKeyDown?.(event);
				if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
					event.preventDefault();
					setAnchor(event.currentTarget);
				} else if (event.key === 'Escape') setAnchor(null);
			}}
			onClick={(event) => {
				props.onClick?.(event);
				if (!event.defaultPrevented) setAnchor(anchor ? null : event.currentTarget);
			}}
		/>
	);
}
type ContentProps = ComponentProps<Menu['DropdownMenuContent']>;
function OpenMenu(props: ContentProps): ReactElement {
	const { anchor, setAnchor, id } = useActivation();
	const { DropdownMenu: Root, DropdownMenuContent: Content } = use(loadMenu());
	return (
		<Root
			open
			onOpenChange={(open, details) => {
				if (
					!open &&
					!(details.event.target instanceof Node && anchor?.contains(details.event.target))
				) {
					setAnchor(null);
					if (details.reason === 'escape-key' || details.reason === 'item-press') anchor?.focus();
				}
			}}
		>
			<Content {...props} anchor={anchor} id={id} finalFocus={() => anchor} />
		</Root>
	);
}
export function DropdownMenuContent(props: ContentProps): ReactElement | null {
	const { anchor, setAnchor } = useActivation();
	if (!anchor) return null;
	return (
		<ChunkErrorBoundary
			onRetry={() => {
				modulePromise = undefined;
			}}
			onClose={() => {
				setAnchor(null);
				anchor.focus();
			}}
		>
			<Suspense
				fallback={
					<span role="status" className="sr-only">
						Loading menu…
					</span>
				}
			>
				<OpenMenu {...props} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}
export function DropdownMenuGroup(props: ComponentProps<Menu['DropdownMenuGroup']>): ReactElement {
	const { DropdownMenuGroup: View } = use(loadMenu());
	return <View {...props} />;
}

export function DropdownMenuItem(props: ComponentProps<Menu['DropdownMenuItem']>): ReactElement {
	const { DropdownMenuItem: View } = use(loadMenu());
	return <View {...props} />;
}

export function DropdownMenuLabel(props: ComponentProps<Menu['DropdownMenuLabel']>): ReactElement {
	const { DropdownMenuLabel: View } = use(loadMenu());
	return <View {...props} />;
}

export function DropdownMenuRadioGroup(
	props: ComponentProps<Menu['DropdownMenuRadioGroup']>,
): ReactElement {
	const { DropdownMenuRadioGroup: View } = use(loadMenu());
	return <View {...props} />;
}

export function DropdownMenuRadioItem(
	props: ComponentProps<Menu['DropdownMenuRadioItem']>,
): ReactElement {
	const { DropdownMenuRadioItem: View } = use(loadMenu());
	return <View {...props} />;
}

export function DropdownMenuSeparator(
	props: ComponentProps<Menu['DropdownMenuSeparator']>,
): ReactElement {
	const { DropdownMenuSeparator: View } = use(loadMenu());
	return <View {...props} />;
}
