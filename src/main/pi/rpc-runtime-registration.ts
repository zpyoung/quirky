import { basename } from 'node:path'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../runtime/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/structured-agent-launch-composition'
import { pluginPiRpcAgentProfile, type PiRpcAgentProfile } from './rpc-agent-profile'
import { piRpcAgentDefinition, PI_RPC_AGENT } from './rpc-agent-definition'
import { piRpcLaunchPart } from './rpc-launch-resolution'
import { PiRpcSessionAdapter } from './rpc-session-adapter'
import { PI_RPC_RUNTIME_METADATA, piRpcRuntimeMetadata } from './rpc-runtime-metadata'
import { sharedPiSessionHistory } from './pi-session-history'

function createPiRpcAdapter(
  context: StructuredAgentAdapterContext,
  profile?: PiRpcAgentProfile
): StructuredAgentRuntimeAdapter {
  const { deps } = context
  const compose = () =>
    composeStructuredLaunch(
      profile ? piRpcAgentDefinition(profile.agent) : PI_RPC_AGENT,
      structuredAgentLaunchSources(context),
      piRpcLaunchPart(profile ? { profile } : {})
    )
  return new PiRpcSessionAdapter({
    resolveLaunch: (profile ? undefined : deps.resolvePiLaunch) ?? compose(),
    ...(profile ? { profile } : {}),
    ...(deps.openPiConnection ? { openConnection: deps.openPiConnection } : {}),
    ...(deps.readProcessStartTime ? { readProcessStartTime: deps.readProcessStartTime } : {}),
    onLifecycle: context.deliverLifecycle,
    onChildWorkEvidence: (sessionId, evidence) =>
      context.host()?.publishChildWorkEvidence(sessionId, evidence),
    onSettled: ({ sessionId, clientMessageId, outcome }) => {
      if (outcome.state === 'admitted') {
        return
      }
      context.followUps.onDispatchSettledLate({
        sessionId,
        clientMessageId,
        ...(outcome.state === 'accepted' ? { providerIdentity: outcome.providerIdentity } : outcome)
      })
    },
    logger: deps.logger
  })
}

export const PI_RPC_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration = Object.assign(
  PI_RPC_RUNTIME_METADATA,
  { createAdapter: (context: StructuredAgentAdapterContext) => createPiRpcAdapter(context) }
)

/** The registration of an approved plugin agent on the `pi-rpc` driver. Its chats share Pi's
 *  session files and history rows, and it adopts no terminal session. */
export function pluginPiRpcRuntimeRegistration(
  approved: Pick<ApprovedPluginAgent, 'agent' | 'harness' | 'rootDir'>
): StructuredAgentRuntimeRegistration {
  const profile = pluginPiRpcAgentProfile(approved)
  const metadata = piRpcRuntimeMetadata(
    {
      transcriptImport: null,
      sessionHistory: sharedPiSessionHistory([basename(approved.harness.command).toLowerCase()])
    },
    profile
  )
  return { ...metadata, createAdapter: (context) => createPiRpcAdapter(context, profile) }
}
