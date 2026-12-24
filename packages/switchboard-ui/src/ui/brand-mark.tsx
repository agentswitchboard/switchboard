// SwitchboardBrandIcon adapts AgentStudio's Sources/AgentStudio/Resources/AppIcon.svg at
// bb6fe6735a72176c83b4e66eb6bb23e5bf0e1dd6. Owner-origin material, copyright 2025 Shravan
// Sunder, doing business as AskLuna (distributed here under FSL-1.1-ALv2; see LICENSE and
// THIRD_PARTY_NOTICES.md#agent-studio-app-icon).
import { cn } from 'cn';
import { useId, type ReactElement, type ReactNode } from 'react';

/** How large the brand icon is drawn: beside the wordmark, or as a ceremony's 44px hero mark. */
export type SwitchboardBrandIconSize = 'compact' | 'hero';

const brandIconFrameClass: Readonly<Record<SwitchboardBrandIconSize, string>> = {
	compact: 'size-6 rounded-md',
	hero: 'size-11 rounded-xl border border-border',
};

/**
 * The Switchboard brand icon: Agent Studio's stacked-terminal mark (`AppIcon.svg`), drawn inline.
 * Colors come from the `sb-brand-icon*` classes in `theme.css`, so the markup carries no raw
 * colors, no inline styles and no runtime `<style>`. Gradient and filter IDs come from `useId`,
 * so any number of icons can share a page.
 */
export function SwitchboardBrandIcon(props: {
	readonly size: SwitchboardBrandIconSize;
}): ReactElement {
	const instanceId = useId();
	const backgroundId = `sb-brand-bg-${instanceId}`;
	const backShadowId = `sb-brand-back-shadow-${instanceId}`;
	const middleShadowId = `sb-brand-middle-shadow-${instanceId}`;
	const frontShadowId = `sb-brand-front-shadow-${instanceId}`;
	return (
		<span
			data-slot="switchboard-brand-icon"
			className={cn('inline-block shrink-0 overflow-hidden', brandIconFrameClass[props.size])}
		>
			<svg viewBox="0 0 1024 1024" aria-hidden="true" focusable="false" className="block size-full">
				<defs>
					<radialGradient id={backgroundId} cx="50%" cy="50%" r="60%">
						<stop offset="0%" className="sb-brand-icon-bg-center" />
						<stop offset="100%" className="sb-brand-icon-bg-edge" />
					</radialGradient>
					<filter id={backShadowId} x="-30%" y="-30%" width="160%" height="170%">
						<feDropShadow
							dx="0"
							dy="6"
							stdDeviation="10"
							floodOpacity="0.35"
							className="sb-brand-icon-shadow"
						/>
						<feDropShadow
							dx="0"
							dy="0"
							stdDeviation="4"
							floodOpacity="0.2"
							className="sb-brand-icon-glow"
						/>
					</filter>
					<filter id={middleShadowId} x="-30%" y="-30%" width="160%" height="170%">
						<feDropShadow
							dx="0"
							dy="10"
							stdDeviation="14"
							floodOpacity="0.3"
							className="sb-brand-icon-shadow"
						/>
						<feDropShadow
							dx="0"
							dy="0"
							stdDeviation="4"
							floodOpacity="0.2"
							className="sb-brand-icon-glow"
						/>
					</filter>
					<filter id={frontShadowId} x="-25%" y="-20%" width="150%" height="160%">
						<feDropShadow
							dx="0"
							dy="14"
							stdDeviation="20"
							floodOpacity="0.25"
							className="sb-brand-icon-shadow"
						/>
					</filter>
				</defs>
				<rect width="1024" height="1024" fill={`url(#${backgroundId})`} />
				<g transform="translate(570, 522) scale(1.2) translate(-512, -512)">
					<g transform="translate(425, 500) rotate(-12)" opacity="0.9">
						<rect
							x="-280"
							y="-185"
							width="560"
							height="370"
							rx="48"
							strokeWidth="6"
							filter={`url(#${backShadowId})`}
							className="sb-brand-icon-back"
						/>
					</g>
					<g transform="translate(468, 496) rotate(7)" opacity="0.9">
						<rect
							x="-290"
							y="-188"
							width="580"
							height="376"
							rx="50"
							strokeWidth="7"
							filter={`url(#${middleShadowId})`}
							className="sb-brand-icon-middle"
						/>
					</g>
					<g transform="translate(512, 512)">
						<rect
							x="-305"
							y="-195"
							width="610"
							height="390"
							rx="52"
							strokeWidth="11"
							filter={`url(#${frontShadowId})`}
							className="sb-brand-icon-front"
						/>
						<path
							d="M-100 -60 L-30 -8 L-100 44"
							strokeWidth="28"
							strokeLinecap="round"
							strokeLinejoin="round"
							className="sb-brand-icon-prompt"
						/>
						<path
							d="M20 46 L120 46"
							strokeWidth="24"
							strokeLinecap="round"
							className="sb-brand-icon-prompt"
						/>
					</g>
				</g>
			</svg>
		</span>
	);
}

/** The compact brand row (icon and wordmark) for the shell and frames without a ceremony mark. */
export function BrandMark(): ReactElement {
	return (
		<div className="inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight text-foreground">
			<SwitchboardBrandIcon size="compact" />
			<span>Switchboard</span>
		</div>
	);
}

export interface CeremonyMarkProps {
	/** The current step's or method's icon, shown as a small badge on the mark's corner. */
	readonly badge: ReactNode;
	readonly className?: string;
}

/**
 * A ceremony's identity mark: the 44px brand icon with the current step's icon as a corner badge,
 * so one mark says both "Switchboard" and what is being asked.
 */
export function CeremonyMark(props: CeremonyMarkProps): ReactElement {
	return (
		<span
			data-slot="ceremony-mark"
			className={cn('relative inline-block size-11 shrink-0', props.className)}
		>
			<SwitchboardBrandIcon size="hero" />
			<span
				data-slot="ceremony-mark-badge"
				className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-md border border-border bg-card text-primary-text shadow-sm [&_svg]:size-3"
			>
				{props.badge}
			</span>
		</span>
	);
}
