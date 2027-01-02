import '#sign-in-core/pages/islands/zod-without-jit';
import { ToastRegion } from '@agent-collaboration/switchboard-ui/ui/toast';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

import {
	signInIslandAttribute,
	signInIslandStateSchema,
	type SignInIslandState,
} from '#sign-in-core/pages/islands/sign-in-island-state';

import { installAppZoomGuard } from './app-zoom-guard';

interface MountedIsland {
	readonly root: HTMLElement;
	readonly state: SignInIslandState;
}

let pageTree: {
	readonly container: HTMLElement;
	readonly reactRoot: Root;
	readonly islands: MountedIsland[];
} | null = null;

const mountedIslandAttribute = 'data-sign-in-island-mounted';

export function unmountPageIslands(page: Document): void {
	const mountedTree = pageTree;
	if (mountedTree === null || mountedTree.container.ownerDocument !== page) return;
	pageTree = null;
	mountedTree.reactRoot.unmount();
	mountedTree.container.remove();
	for (const island of mountedTree.islands) island.root.removeAttribute(mountedIslandAttribute);
}

/** Mounts the page's client SPA roots idempotently with a single React tree + ToastRegion. */
export function mountPageIslands(
	page: Document,
	renderIsland: (state: SignInIslandState, root: HTMLElement) => ReactElement | null,
): void {
	installAppZoomGuard(page);
	if (pageTree !== null && !pageTree.container.isConnected) {
		unmountPageIslands(pageTree.container.ownerDocument);
	}
	const added: MountedIsland[] = [];
	for (const root of page.querySelectorAll<HTMLElement>(`[${signInIslandAttribute}]`)) {
		if (
			root.hasAttribute(mountedIslandAttribute) ||
			pageTree?.islands.some((island) => island.root === root)
		) {
			continue;
		}
		const parsedState = signInIslandStateSchema.safeParse(
			JSON.parse(root.dataset['islandState'] ?? 'null'),
		);
		if (!parsedState.success) continue;
		root.replaceChildren();
		root.setAttribute(mountedIslandAttribute, '');
		added.push({ root, state: parsedState.data });
	}
	if (added.length === 0) return;
	if (pageTree === null) {
		const container = page.createElement('div');
		page.body.append(container);
		pageTree = { container, reactRoot: createRoot(container), islands: [] };
	}
	pageTree.islands.push(...added);
	pageTree.reactRoot.render(
		<>
			{pageTree.islands.map((island, index) =>
				createPortal(renderIsland(island.state, island.root), island.root, String(index)),
			)}
			<ToastRegion />
		</>,
	);
}
