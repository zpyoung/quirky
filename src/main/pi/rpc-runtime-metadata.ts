import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session-account-home'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentCliConversations } from '../native-chat/structured-agent-cli-conversations'
import type { StructuredAgentRuntimeMetadata } from '../runtime/structured-agent-runtime-registration-types'
import {
  resolvePiRpcCommand,
  supportsPiRpcVersion,
  type PiRpcAgentProfile
} from './rpc-agent-profile'
import { piRpcAgentDefinition, PI_RPC_AGENT } from './rpc-agent-definition'
import { createPiModelCatalogProbe } from './rpc-model-catalog-probe'
import { PI_SESSION_HISTORY } from './pi-session-history'
import { PI_TRANSCRIPT_IMPORT } from './pi-transcript-import'
import { hostPluginPiFolder } from './rpc-plugin-agent-folder'

/** The account, catalog and history facts of built-in Pi, or of the plugin agent `profile` names. */
export function piRpcRuntimeMetadata(
  conversations: StructuredAgentCliConversations,
  profile?: PiRpcAgentProfile
): StructuredAgentRuntimeMetadata {
  const definition = profile ? piRpcAgentDefinition(profile.agent) : PI_RPC_AGENT
  return {
    definition,
    modelCatalog: (context) => ({
      kind: 'probe',
      // `--list-models` marks no model as the one Pi runs by default.
      listingNamesConfiguredModel: false,
      probe: createPiModelCatalogProbe({
        // The environment a chat's launch starts from too.
        resolveEnvironment: () => context.environment.resolveAgentEnvironment(definition.agent),
        refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
        ...(profile ? { profile } : {}),
        ...(context.deps.resolveAgentCommandSettings
          ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
          : {})
      })
    }),
    ...conversations,
    supportsLocation: supportsSupervisedProviderChildLocation,
    // The check reads `--version` and a bare version, which a plugin's version label is not.
    ...(profile
      ? {}
      : {
          launchCheck: {
            resolveLaunch: (env, commandSettings) => ({
              command: resolvePiRpcCommand(env, commandSettings),
              env
            }),
            supportsVersion: supportsPiRpcVersion
          }
        }),
    // Built-in Pi never takes the folder from the login shell.
    resolveAccountHome: async ({ launchEnv }) =>
      agentSessionAccountHome(
        definition,
        profile
          ? await hostPluginPiFolder(launchEnv)
          : launchEnv.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.pi', 'agent')
      )
  }
}

export const PI_RPC_RUNTIME_METADATA = piRpcRuntimeMetadata({
  transcriptImport: PI_TRANSCRIPT_IMPORT,
  sessionHistory: PI_SESSION_HISTORY
})
