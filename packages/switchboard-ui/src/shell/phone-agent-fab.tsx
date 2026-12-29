import { cn } from 'cn';
import { CommandIcon } from 'lucide-react';
import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';

import { useSoftwareKeyboardOpen } from './phone-bottom-tab-bar';

/**
 * The page's floating message composer: `open` also covers the shell shown while its code loads,
 * `minimized` is the pill above the tab bar.
 */
export type ShellComposeState = 'closed' | 'open' | 'minimized';

/**
 * The phone's `⌘K` button, bottom right above the tab bar and below the message composer. While the
 * agent, a composer or a keyboard needs the space it is only transparent and inert, never unmounted
 * or `display: none`: folding the agent focuses it before the shell renders again.
 */
export function PhoneAgentFab(props: {
	readonly agentOpen: boolean;
	readonly hasSelection: boolean;
	readonly composeState: ShellComposeState;
	readonly responsive: boolean;
	readonly onOpenCommandBar: () => void;
	readonly onPrepareCommandBar?: (() => void) | undefined;
}): ReactElement {
	const keyboardOpen = useSoftwareKeyboardOpen();
	const hidden = props.agentOpen || keyboardOpen || props.composeState === 'open';
	return (
		<button
			type="button"
			data-sb-phone-agent-fab=""
			data-sb-agent-trigger={props.agentOpen ? 'open' : 'resting'}
			aria-label="Ask Switchboard"
			aria-expanded={props.agentOpen}
			{...(hidden ? { 'aria-hidden': true, tabIndex: -1 } : {})}
			className={cn(
				'sb-phone-agent-fab fixed z-30 grid cursor-pointer place-items-center border border-primary-border text-primary-text shadow-float outline-none transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100',
				props.responsive ? 'sm:hidden' : '',
				hidden ? 'pointer-events-none opacity-0' : '',
			)}
			onPointerDown={props.onPrepareCommandBar}
			onTouchStart={props.onPrepareCommandBar}
			// Keep the sheet's focus change inside the tap, so the phone raises its keyboard.
			onClick={(): void => flushSync(props.onOpenCommandBar)}
		>
			<CommandIcon className="size-4.5" aria-hidden="true" />
			{props.hasSelection ? (
				<span data-sb-agent-context-dot="" className="sb-phone-agent-fab-dot" aria-hidden="true" />
			) : null}
		</button>
	);
}
