function continuationSearch(resume: string | null, deviceUserCode: string | undefined): string {
	if (resume !== null) return `?authorize=${encodeURIComponent(resume)}`;
	return deviceUserCode === undefined ? '' : `?device=${encodeURIComponent(deviceUserCode)}`;
}

export function factorAction(path: string, resume: string | null, deviceUserCode?: string): string {
	return `/api/auth/two-factor/${path}${continuationSearch(resume, deviceUserCode)}`;
}

export function ownerReadyLocation(resume: string | null, deviceUserCode?: string): string {
	return `/owner-ready${continuationSearch(resume, deviceUserCode)}`;
}
