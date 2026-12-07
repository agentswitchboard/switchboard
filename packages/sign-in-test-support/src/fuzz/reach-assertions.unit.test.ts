import { expect, it } from 'vitest';

import { createReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';

it('counts observations independently and returns a snapshot', (): void => {
	const generated = createReachTracker(['accepted', 'refused']);
	const pinned = createReachTracker(['accepted', 'refused']);
	generated.mark('accepted');
	const snapshot = generated.counts();
	generated.mark('accepted');
	pinned.mark('refused');

	expect(snapshot).toEqual(
		new Map([
			['accepted', 1],
			['refused', 0],
		]),
	);
	expect(generated.counts()).toEqual(
		new Map([
			['accepted', 2],
			['refused', 0],
		]),
	);
	expect(pinned.counts()).toEqual(
		new Map([
			['accepted', 0],
			['refused', 1],
		]),
	);
});

it('identifies every missing outcome and succeeds once each is observed', (): void => {
	const tracker = createReachTracker(['accepted', 'refused', 'expired']);
	tracker.mark('accepted');
	expect(() => tracker.assertAllReached('Campaign')).toThrow(
		new Error(
			'Campaign missed refused, expired. Observed counts: {"accepted":1,"refused":0,"expired":0}',
		),
	);

	tracker.mark('refused');
	tracker.mark('expired');
	tracker.assertAllReached('Campaign');
});

it('refuses an unknown outcome without changing the counts', (): void => {
	const tracker = createReachTracker<string>(['accepted']);
	expect(() => tracker.mark('unexpected')).toThrow(new Error('Unknown reach outcome: unexpected'));
	expect(tracker.counts()).toEqual(new Map([['accepted', 0]]));
});
