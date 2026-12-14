// The structured agent Avatar and Bot chats run on when their engine is Mercury. It lists no models,
// imports no CLI transcripts and owns no Session History rows: every chat of it is one a supervisor
// runtime started, and its model and key belong to that profile's settings.

import { join } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session-account-home'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentRuntimeMetadata } from '../runtime/structured-agent-runtime-registration-types'

/** The id space of a Mercury chat's handle: the owner's own session id. */
export const MERCURY_SUPERVISOR_HANDLE_TRANSPORT = 'mercury-native'

export const MERCURY_SUPERVISOR_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: MERCURY_SUPERVISOR_AGENT,
  handleTransport: MERCURY_SUPERVISOR_HANDLE_TRANSPORT,
  // names the host's Mercury folder; no Mercury chat inherits a personal account home
  accountHomeVariable: 'QUIRKY_MERCURY_ROOT',
  capabilities: {
    rewind: false,
    compact: false,
    contextUsage: false,
    imagePrompts: false,
    steering: 'queue',
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: () => false,
    fallbackModels: () => null,
    effortDefaultsToModel: false
  }
}

export const MERCURY_SUPERVISOR_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: MERCURY_SUPERVISOR_STRUCTURED_AGENT,
  modelCatalog: () => ({
    kind: 'unavailable',
    reason: "A Mercury profile's model is chosen in its settings."
  }),
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  supportsLocation: supportsSupervisedProviderChildLocation,
  resolveAccountHome: async (_request, { stateDirectory }) =>
    agentSessionAccountHome(MERCURY_SUPERVISOR_STRUCTURED_AGENT, join(stateDirectory, 'mercury'))
}
