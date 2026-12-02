import type { ReactElement } from 'react';

export function BrandMark(): ReactElement {
	return (
		<div className="inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight text-foreground">
			<span className="sb-brand-mark grid size-6 place-items-center rounded-md text-xs font-extrabold text-primary-foreground">
				S
			</span>
			<span>Switchboard</span>
		</div>
	);
}
