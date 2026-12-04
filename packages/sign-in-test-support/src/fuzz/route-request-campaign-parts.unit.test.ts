import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { FailureReplay } from '#sign-in-test-support/fuzz/fuzz-settings';
import { requestFamilies } from '#sign-in-test-support/fuzz/request-families/index';
import { routeKey } from '#sign-in-test-support/fuzz/route-classification';
import {
	registerRouteRequestCampaignPart,
	routeRequestCampaignGroups,
	routeRequestCampaignPartCount,
	routeRequestGroupsForPart,
	routeRequestPartForGroup,
	type RouteRequestCampaignGroup,
} from '#sign-in-test-support/fuzz/route-request-campaign-parts';

function groupKey(group: RouteRequestCampaignGroup): string {
	return `${routeKey(group.family.route)}::${group.caller}`;
}

describe('route-requests campaign partition', () => {
	it('partitions all route-caller groups into pairwise disjoint parts whose union equals the full inventory', () => {
		// Arrange
		const allGroups = routeRequestCampaignGroups();
		const expectedCount = requestFamilies.reduce(
			(total, family) => total + family.callers.length,
			0,
		);
		expect(expectedCount).toBeGreaterThan(0);
		expect(allGroups).toHaveLength(expectedCount);

		// Act
		const parts = Array.from({ length: routeRequestCampaignPartCount }, (_, index) =>
			routeRequestGroupsForPart(index + 1),
		);

		// Assert: every part is non-empty, pairwise disjoint, and their union matches the full inventory.
		const seenKeys = new Set<string>();
		for (const partGroups of parts) {
			expect(partGroups.length).toBeGreaterThan(0);
			for (const group of partGroups) {
				const key = groupKey(group);
				expect(seenKeys.has(key)).toBe(false);
				seenKeys.add(key);
			}
		}

		const allKeys = allGroups.map(groupKey);
		expect(seenKeys.size).toBe(allGroups.length);
		expect([...seenKeys].toSorted()).toEqual(allKeys.toSorted());
	});

	it('maps every registered group to its unique owning part and returns undefined for unknown groups', () => {
		// Arrange / Act / Assert
		for (let part = 1; part <= routeRequestCampaignPartCount; part += 1) {
			for (const group of routeRequestGroupsForPart(part)) {
				expect(routeRequestPartForGroup(routeKey(group.family.route), group.caller)).toBe(part);
			}
		}
		expect(routeRequestPartForGroup('GET /does-not-exist', 'signed-out')).toBeUndefined();
		expect(() => routeRequestPartForGroup('GET /', 'signed-out', 0)).toThrow(RangeError);
	});

	it('throws loudly with the owning part filename when SIGN_IN_FUZZ_REPLAY targets a non-owning part', () => {
		// Arrange: pick the first group owned by part 1 and attempt to register part 2 with that replay.
		const part1Group = routeRequestGroupsForPart(1)[0];
		expect(part1Group).toBeDefined();
		if (part1Group === undefined) {
			return;
		}
		const replay: FailureReplay = {
			seed: 20261117,
			offset: 0,
			route: routeKey(part1Group.family.route),
			caller: part1Group.caller,
			variant: 'query|-|valid',
			mode: 'scheduled',
			evidence: { draws: [], complete: true },
		};

		// Act / Assert
		expect(() => registerRouteRequestCampaignPart(2, replay)).toThrow(
			`SIGN_IN_FUZZ_REPLAY names ${replay.route} as ${replay.caller}, which belongs to route-requests-part-1.host.e2e.test.ts (not part 2); target that file to replay it.`,
		);
	});

	it('has host E2E part files on disk for exactly parts 1..N and no unsplit campaign file', async () => {
		// Arrange
		const fuzzDir = path.dirname(fileURLToPath(import.meta.url));
		const expectedPartFiles = Array.from(
			{ length: routeRequestCampaignPartCount },
			(_, index) => `route-requests-part-${String(index + 1)}.host.e2e.test.ts`,
		);

		// Act
		const entries = await readdir(fuzzDir);
		const actualRouteRequestFiles = entries
			.filter((entry) => entry.startsWith('route-requests') && entry.endsWith('.host.e2e.test.ts'))
			.toSorted();

		// Assert
		expect(actualRouteRequestFiles).toEqual(expectedPartFiles);
	});

	it('rejects out-of-range or non-integer part numbers', () => {
		expect(() => routeRequestGroupsForPart(0)).toThrow(RangeError);
		expect(() => routeRequestGroupsForPart(routeRequestCampaignPartCount + 1)).toThrow(RangeError);
		expect(() => routeRequestGroupsForPart(1.5)).toThrow(RangeError);
		expect(() => routeRequestGroupsForPart(1, 0)).toThrow(RangeError);
	});
});
