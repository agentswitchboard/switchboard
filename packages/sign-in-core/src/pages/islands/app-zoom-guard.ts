const guardedDocuments = new WeakSet<Document>();

/** Block WebKit page zoom without intercepting the map's touch events. */
export function installAppZoomGuard(page: Document): void {
	if (guardedDocuments.has(page)) return;
	guardedDocuments.add(page);
	page.addEventListener('gesturestart', (event: Event): void => event.preventDefault(), {
		passive: false,
	});
}
