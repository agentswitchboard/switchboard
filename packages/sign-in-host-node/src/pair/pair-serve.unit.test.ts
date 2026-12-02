import { expect, it } from 'vitest';

import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import { changeServe, type ServeMapping } from '#sign-in-host-node/pair/pair-serve';

const mapping: ServeMapping = {
	host: 'work.example.ts.net',
	port: 443,
	target: 'http://127.0.0.1:9200',
};

const statusCommand = ['serve', 'status', '--json'];
const claimCommand = ['serve', '--bg', '--https=443', 'http://127.0.0.1:9200'];
const releaseCommand = ['serve', '--https=443', 'off'];

function recordedServe(stdout: string): {
	readonly run: RunPairCommand;
	readonly calls: readonly (readonly string[])[];
} {
	const calls: (readonly string[])[] = [];
	const run: RunPairCommand = (program, args) => {
		expect(program).toBe('tailscale');
		calls.push(args);
		return Promise.resolve({ kind: 'returned', code: 0, stdout, stderr: '' });
	};
	return { run, calls };
}

it('claims an empty Serve port and issues no release for it', async (): Promise<void> => {
	const { run, calls } = recordedServe('{}');
	expect(await changeServe(run, mapping, 'release')).toBe(false);
	expect(await changeServe(run, mapping, 'claim')).toBe(true);
	expect(calls).toEqual([statusCommand, statusCommand, claimCommand]);
});

it.each(['', '/'])(
	'leaves an owned mapping alone on claim and releases it (target suffix %j)',
	async (suffix): Promise<void> => {
		const { run, calls } = recordedServe(`{
		"TCP": {"443": {"HTTPS": true}},
		"Web": {"work.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9200${suffix}"}}}}
	}`);
		expect(await changeServe(run, mapping, 'claim')).toBe(false);
		expect(await changeServe(run, mapping, 'release')).toBe(true);
		expect(calls).toEqual([statusCommand, statusCommand, releaseCommand]);
	},
);

it.each([
	[
		'a foreign proxy',
		`{
		"TCP": {"443": {"HTTPS": true}},
		"Web": {"work.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9999"}}}}
	}`,
	],
	[
		'a Funnel',
		`{
		"TCP": {"443": {"HTTPS": true}},
		"Web": {"work.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9200"}}}},
		"AllowFunnel": {"work.example.ts.net:443": true}
	}`,
	],
	[
		'a foreground mapping',
		`{
		"Foreground": {"session-1": {
			"TCP": {"443": {"HTTPS": true}},
			"Web": {"work.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9200"}}}}
		}}
	}`,
	],
	[
		'multiple Web handlers',
		`{
		"TCP": {"443": {"HTTPS": true}},
		"Web": {"work.example.ts.net:443": {"Handlers": {
			"/": {"Proxy": "http://127.0.0.1:9200"},
			"/other": {"Proxy": "http://127.0.0.1:9999"}
		}}}
	}`,
	],
	['a non-HTTPS TCP listener', '{"TCP": {"443": {"TCPForward": "127.0.0.1:9200"}}}'],
])('refuses to claim or release a port used by %s', async (_description, json): Promise<void> => {
	const { run, calls } = recordedServe(json);
	await expect(changeServe(run, mapping, 'claim')).rejects.toThrow(
		'Tailscale HTTPS port 443 already has a different mapping.',
	);
	expect(await changeServe(run, mapping, 'release')).toBe(false);
	expect(calls).toEqual([statusCommand, statusCommand]);
});
