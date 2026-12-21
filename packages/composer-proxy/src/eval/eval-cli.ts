import type { ComposerProxyEnv } from '../upstream-client.js';
import { runComposerEvalSuite, formatComposerEvalMarkdown } from './run-eval.js';

async function main(): Promise<void> {
	const env: ComposerProxyEnv = {
		...(process.env.OPENROUTER_API_KEY === undefined
			? {}
			: { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY }),
		...(process.env.CF_ACCOUNT_ID === undefined
			? {}
			: { CF_ACCOUNT_ID: process.env.CF_ACCOUNT_ID }),
		...(process.env.CF_AI_GATEWAY_ID === undefined
			? {}
			: { CF_AI_GATEWAY_ID: process.env.CF_AI_GATEWAY_ID }),
		...(process.env.CF_AIG_TOKEN === undefined ? {} : { CF_AIG_TOKEN: process.env.CF_AIG_TOKEN }),
		...(process.env.COMPOSER_UPSTREAM_URL === undefined
			? {}
			: { COMPOSER_UPSTREAM_URL: process.env.COMPOSER_UPSTREAM_URL }),
		...(process.env.COMPOSER_MODEL === undefined
			? {}
			: { COMPOSER_MODEL: process.env.COMPOSER_MODEL }),
	};
	const report = await runComposerEvalSuite({ env });
	process.stdout.write(
		`${formatComposerEvalMarkdown(report)}\n\n${JSON.stringify(report, null, 2)}\n`,
	);
	if (!report.thresholdsMet) {
		process.exitCode = 1;
	}
}

await main();
