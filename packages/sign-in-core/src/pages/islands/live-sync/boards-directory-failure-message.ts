export function boardsDirectoryFailureMessage(reason: string): string {
	if (reason === 'unavailable') return 'Workspaces are unavailable. Refresh to try again.';
	if (reason === 'notPermitted') return 'You do not have permission to read this board.';
	if (reason === 'authorityLapsed' || reason === 'sessionProofNotAccepted')
		return 'Sign in again to view this board.';
	return 'Switchboard could not load this board. Refresh to try again.';
}
