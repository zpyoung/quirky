import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../runtime/structured-agent-runtime-registration-types'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/structured-agent-launch-composition'
import type { PiRpcAgentProfile } from './rpc-agent-profile'
import { piRpcAgentDefinition, PI_RPC_AGENT } from './rpc-agent-definition'
import { ChatContext } from '../native-chat/chat-context/chat-context'
import type { HarnessCapabilitySources } from './harness-bridge/chat-capabilities'
import { HarnessBridgeRecords } from './harness-bridge/harness-bridge-records'
import {
  observeHistorySource,
  TrajectoryHistoryService
} from '../trajectory-history/trajectory-history-service'
import { piRpcLaunchPart } from './rpc-launch-resolution'
import { PiRpcSessionAdapter } from './rpc-session-adapter'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import { PI_RPC_RUNTIME_METADATA, piRpcRuntimeMetadata } from './rpc-runtime-metadata'
import { sharedPiSessionHistory } from './pi-session-history'

function createPiRpcAdapter(
  context: StructuredAgentAdapterContext,
  capabilities: HarnessCapabilitySources,
  profile?: PiRpcAgentProfile
): StructuredAgentRuntimeAdapter {
  const { deps } = context
  const compose = () =>
    composeStructuredLaunch(
      profile ? piRpcAgentDefinition(profile.agent) : PI_RPC_AGENT,
      structuredAgentLaunchSources(context),
      piRpcLaunchPart({
        ...(profile ? { profile } : {}),
        stateDirectory: deps.stateDirectory
      })
    )
  const history = (): TrajectoryHistoryService | null => {
    const observed = deps.traceObservation?.()
    if (!observed) {
      return null
    }
    return new TrajectoryHistoryService({
      collect: observeHistorySource(observed, (sessionId) => {
        const record = context.store.getRecord(sessionId)
        return record
          ? { sessionId: record.sessionId, provider: record.provider, location: record.location }
          : null
      }),
      sessionHandleOf: async (caller) => {
        if (caller.kind !== 'session') {
          return null
        }
        const record = context.store.getRecord(caller.sessionId)
        if (!record) {
          return null
        }
        const opening = await observed.openCollection(
          { record, holdsProof: true },
          TRAJECTORY_CAPABILITIES
        )
        return opening.scope.session
      }
    })
  }
  return new PiRpcSessionAdapter({
    resolveLaunch: (profile ? undefined : deps.resolvePiLaunch) ?? compose(),
    harness: {
      records: new HarnessBridgeRecords(() => context.journalDatabase),
      chatContext: new ChatContext(() => context.journalDatabase, deps.contextResources),
      checkPlan: (sessionId) => context.host()?.checkPlan.of(sessionId) ?? null,
      projectKnowledge: (sessionId) => context.host()?.projectKnowledge.of(sessionId) ?? null,
      capabilities,
      reportViews: (sessionId) => context.host()?.views.reports(sessionId) ?? null,
      delegation: (sessionId) =>
        context.host()?.consultLifecycle?.delegationOf?.(sessionId) ?? null,
      changeOwnership: (sessionId) => context.host()?.changeOwnership.of(sessionId) ?? null,
      delegationTurnedOff: (agent) =>
        context.host()?.consultLifecycle?.delegationTurnedOff?.(agent),
      trajectory: { historyService: history }
    },
    ...(profile ? { profile } : {}),
    progressObservation: () => deps.piProgressObservation?.() ?? false,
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
  {
    createAdapter: (context: StructuredAgentAdapterContext) =>
      createPiRpcAdapter(context, { plugins: null })
  }
)

/** The registration of a plugin agent on the `pi-rpc` driver, over the profile that answers for its
 *  approval. Its chats share Pi's session files, and it adopts no terminal session. */
export function pluginPiRpcRuntimeRegistration(
  profile: PiRpcAgentProfile,
  capabilities: HarnessCapabilitySources
): StructuredAgentRuntimeRegistration {
  const metadata = piRpcRuntimeMetadata(
    // The caller adds the commands a terminal resume of its program runs.
    { transcriptImport: null, sessionHistory: sharedPiSessionHistory([]) },
    profile
  )
  return {
    ...metadata,
    createAdapter: (context) => createPiRpcAdapter(context, capabilities, profile)
  }
}
