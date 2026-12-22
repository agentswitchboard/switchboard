import { act } from 'react';
import { vi } from 'vitest';

/** Start the fake clock before the opening render schedules the guard. */
export async function openDialogAndAdvanceGuard(open: () => Promise<void>): Promise<void> {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		await open();
		await act(async () => {
			vi.advanceTimersByTime(150);
		});
	} finally {
		vi.useRealTimers();
	}
}
