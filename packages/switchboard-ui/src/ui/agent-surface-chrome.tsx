import type { AgentSurfacePresentation } from '../agent-surface/agent-surface-layout';
import type { PhoneKeyboardViewport } from '../shell/phone-keyboard-viewport';

export { useVisualViewportBottomInset } from '../shell/phone-keyboard-viewport';

export {
	resolveAgentSurfacePresentation,
	quantizeAgentSurfaceOriginPercent,
} from '../agent-surface/agent-surface-layout';

export function surfaceChromeClassName(presentation: AgentSurfacePresentation): string {
	switch (presentation) {
		case 'pane':
			// Not clipped: the drip line (CSS `::before`) reaches up out of the island to the top bar.
			return 'rounded-lg border border-wb-border-selected bg-card';
		case 'floating':
			return 'overflow-hidden rounded-lg border border-float-border bg-card shadow-float';
		case 'dock-column':
			return 'overflow-hidden rounded-lg border border-wb-border-selected bg-card';
		case 'dock-drawer':
			return 'overflow-hidden border-l border-float-border bg-card shadow-float';
		case 'sheet':
			return 'overflow-hidden rounded-xl border border-wb-border-selected bg-elevated shadow-float';
		case 'pane-line':
		case 'pill':
			return 'min-w-0';
	}
}

/** The phone sheet's place above an open keyboard, as the stylesheet's 16px steps (page CSP). */
export function agentSheetViewportAttributes(
	presentation: AgentSurfacePresentation,
	viewport: PhoneKeyboardViewport,
): { readonly 'data-agent-kb-inset'?: string; readonly 'data-agent-vv-height'?: string } {
	if (presentation !== 'sheet') return {};
	if (viewport.kind === 'closed') return { 'data-agent-kb-inset': '0' };
	return {
		'data-agent-kb-inset': String(viewport.bottomInsetPx),
		'data-agent-vv-height': String(viewport.visibleHeightPx),
	};
}
