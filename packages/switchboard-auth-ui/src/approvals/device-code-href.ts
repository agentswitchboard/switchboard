export function buildDeviceCodeHref(baseHref: string, userCode: string): string {
	const hashIndex = baseHref.indexOf('#');
	const page = hashIndex < 0 ? baseHref : baseHref.slice(0, hashIndex);
	const fragment = hashIndex < 0 ? '' : baseHref.slice(hashIndex);
	const separator = page.includes('?')
		? page.endsWith('?') || page.endsWith('&')
			? ''
			: '&'
		: '?';
	return `${page}${separator}user_code=${encodeURIComponent(userCode)}${fragment}`;
}
