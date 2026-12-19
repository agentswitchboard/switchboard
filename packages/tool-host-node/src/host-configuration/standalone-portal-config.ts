import {
	standaloneToolPortalConfigSchema,
	validateStandaloneToolPortalConfig,
	type StandaloneToolPortalConfig,
} from '@agent-collaboration/tool-access/contracts';

import { loadJsonConfigFile } from '#node-host/host-configuration/json-config-file';

export {
	toolPortalStandaloneAgentAuthenticationSchema,
	type ToolPortalStandaloneAgentAuthentication,
	toolPortalStandaloneAuthenticationSchema,
	type ToolPortalStandaloneAuthentication,
	toolPortalNetworkAddressSchema,
	type ToolPortalNetworkAddress,
	toolPortalHttpEntrypointSchema,
	type ToolPortalHttpEntrypoint,
	toolPortalMcpEntrypointSchema,
	type ToolPortalMcpEntrypoint,
	toolPortalStdioEntrypointSchema,
	type ToolPortalStdioEntrypoint,
	toolPortalStandaloneEntrypointsSchema,
	type ToolPortalStandaloneEntrypoints,
	standaloneToolPortalConfigSchema,
	type StandaloneToolPortalConfig,
	validateStandaloneToolPortalConfig,
} from '@agent-collaboration/tool-access/contracts';

export async function loadStandaloneToolPortalConfig(
	configPath: string,
): Promise<StandaloneToolPortalConfig> {
	return standaloneToolPortalConfigSchema
		.superRefine(validateStandaloneToolPortalConfig)
		.parse(await loadJsonConfigFile(configPath));
}
