/// <reference types="node" />

// Enter the built owner CLI from the checkout.
import { runOwnerCli } from '#auth-owner-cli';

// Node's default listener prints before additional listeners run. Keep its
// formatting and any other subscribers, filtering only the ML-DSA-65 notice.
const reportWarning = process
	.listeners('warning')
	.find((listener) => listener.name === 'onWarning');
if (reportWarning) {
	process.off('warning', reportWarning);
	process.on('warning', (warning: Error): void => {
		if (warning.name === 'ExperimentalWarning' && warning.message.includes('ML-DSA-65')) return;
		reportWarning.call(process, warning);
	});
}

process.exitCode = await runOwnerCli(process.argv.slice(2));
