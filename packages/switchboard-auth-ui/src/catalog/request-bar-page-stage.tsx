import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { cn } from 'cn';
import type { ReactElement, ReactNode } from 'react';

export interface RequestBarPageStageProps {
	/** True while the Request Bar owns attention; the page dims, blurs and goes inert. */
	readonly engaged: boolean;
	/** Returns attention to the page (dismisses the Request Bar's non-draft surfaces). */
	readonly onReturnToPage: () => void;
	readonly children: ReactNode;
}

/**
 * Page area beneath the Request Bar. The children keep one stable element path whether or not
 * the bar is engaged, so page islands never remount when engagement toggles.
 */
export function RequestBarPageStage(props: RequestBarPageStageProps): ReactElement {
	return (
		<div data-sb-page-stage={props.engaged ? 'engaged' : 'idle'} className="flex flex-col">
			{props.engaged ? (
				<div className="flex justify-center pb-8 sm:pb-12">
					<Button type="button" variant="ghost-faint" size="xs" onClick={props.onReturnToPage}>
						<span>Click dimmed page or press Esc to return</span>
					</Button>
				</div>
			) : null}
			<div className="relative">
				<div
					inert={props.engaged}
					className={cn(
						'transition-all duration-200',
						props.engaged ? 'pointer-events-none opacity-35 blur-xs select-none' : '',
					)}
				>
					{props.children}
				</div>
				{props.engaged ? (
					<div
						aria-hidden="true"
						data-sb-page-backdrop=""
						className="absolute inset-0 z-10 cursor-pointer"
						onClick={props.onReturnToPage}
					/>
				) : null}
			</div>
		</div>
	);
}
