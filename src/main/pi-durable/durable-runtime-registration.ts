import { agentSessionAccountHome } from '../../shared/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/structured-agent-launch-composition'
import { pluginAgentSessionHistory } from '../runtime/structured-agent-roster'
import type { StructuredAgentRuntimeRegistration } from '../runtime/structured-agent-runtime-registration-types'
import { PiDurableSessionAdapter } from './durable-session-adapter'
import { PI_DURABLE_HOME_VARIABLE, piDurableHome } from './durable-session-storage'
import {
  PI_DURABLE_TRANSPORT,
  piDurableLaunchPart,
  type PiDurableAgentProfile
} from './durable-worker-launch'

function piDurableAgentDefinition(agent: string): DirectoryAccountAgentDefinition {
  return {
    agent,
    handleTransport: PI_DURABLE_TRANSPORT,
    accountHomeVariable: PI_DURABLE_HOME_VARIABLE,
    capabilities: {
      rewind: false,
      compact: false,
      contextUsage: false,
      imagePrompts: false,
      steering: 'inject',
      approvalEnforcement: 'provider'
    },
    restingOptions: {
      acceptsKey: () => false,
      fallbackModels: () => null,
      effortDefaultsToModel: false
    }
  }
}

/** The registration of a plugin agent on the `pi-durable` driver, over the profile that answers for
 *  its approval. */
export function piDurableRuntimeRegistration(
  profile: PiDurableAgentProfile
): StructuredAgentRuntimeRegistration {
  const definition = piDurableAgentDefinition(profile.agent)
  return {
    definition,
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory('pi-durable', () => []),
    modelCatalog: () => ({
      kind: 'unavailable',
      reason: `${profile.displayName} has no models to choose: it calls none.`
    }),
    supportsLocation: supportsSupervisedProviderChildLocation,
    resolveAccountHome: async (_request, { stateDirectory }) =>
      agentSessionAccountHome(definition, piDurableHome(stateDirectory)),
    createAdapter: (context) =>
      new PiDurableSessionAdapter({
        profile,
        resolveLaunch: composeStructuredLaunch(
          definition,
          structuredAgentLaunchSources(context),
          piDurableLaunchPart(profile)
        ),
        ...(context.deps.readProcessStartTime
          ? { readProcessStartTime: context.deps.readProcessStartTime }
          : {}),
        readConversation: (sessionId) =>
          agentSessionProviderHandleChainHead(
            context.store.getRecord(sessionId)?.providerHandleChain ?? []
          ),
        onLifecycle: context.deliverLifecycle,
        onSettledLate: context.followUps.onDispatchSettledLate,
        logger: context.deps.logger
      })
  }
}
