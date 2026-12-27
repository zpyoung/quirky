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
import { UNAVAILABLE_CONSULT_SERVICE } from '../native-chat/consult/consult-service-contract'
import {
  piCandidateObjectiveRevision,
  type PiCandidateList,
  type PiCandidateObjectiveState,
  type PiCandidatePreview
} from '../../shared/pi-candidate-checkpoint'
import { PI_RPC_RUNTIME_METADATA, piRpcRuntimeMetadata } from './rpc-runtime-metadata'
import { sharedPiSessionHistory } from './pi-session-history'
import type { PiCheckpointSnapshot } from './rpc-session-progress'

/**
 * Conservative observation-only elapsed-time threshold for the progress matcher: while
 * the existing opt-in progress mode is on, a session running longer than this without a
 * verified gain is reported as low-confidence time-without-gain (cost stays unknown). It
 * controls no intervention by itself; guidance still requires repeated evidence.
 */
export const PI_PROGRESS_UNVERIFIED_MS = 30 * 60_000

/** The slice of the structured host surface the checkpoint snapshot reads. */
export type PiCheckpointSnapshotHost = {
  checkPlan: {
    of: (sessionId: string) => {
      current: () => Promise<{
        revision: string
        items: readonly { status: string }[]
      } | null>
    }
  }
}

/**
 * One verified check-outcome snapshot for this session from the host check plan, or null
 * when the host, plan or read is unavailable. The reference is the checklist revision of
 * that same read, so a delta is only ever computed between two current snapshots.
 */
export async function piCheckpointSnapshot(
  host: PiCheckpointSnapshotHost | null,
  sessionId: string
): Promise<PiCheckpointSnapshot | null> {
  if (!host) {
    return null
  }
  let list
  try {
    list = await host.checkPlan.of(sessionId).current()
  } catch {
    return null
  }
  if (!list) {
    return null
  }
  const passed = list.items.filter((item) => item.status === 'passed').length
  const failed = list.items.filter((item) => item.status === 'failed').length
  return { reference: list.revision, passed, failed }
}

/** The slice of the structured host surface the checkpoint preview reads. `objective` is
 *  optional only so an older host surface without the read keeps the legacy fallback. */
export type CandidateCheckpointPreviewHost = {
  candidateCheckpoints: {
    objective?: (params: { sessionId: string }) => Promise<PiCandidateObjectiveState>
    list(params: { sessionId: string; objectiveRevision: string }): Promise<PiCandidateList>
    preview(params: {
      sessionId: string
      objectiveRevision: string
      candidate: number
    }): Promise<PiCandidatePreview>
  }
}

/**
 * One line of real candidate-checkpoint preview text for the progress surface, or null. A
 * typed host that serves objective reads must answer them: a failed lookup is unavailable
 * authority and yields no preview at all, never the legacy revision. Only an older host
 * surface without the read keeps the legacy fallback, and a successful legacy answer from
 * the host itself is used as-is.
 */
export async function piCheckpointPreviewText(
  host: CandidateCheckpointPreviewHost | null,
  sessionId: string
): Promise<string | null> {
  if (!host) {
    return null
  }
  let objectiveRevision = piCandidateObjectiveRevision()
  if (typeof host.candidateCheckpoints.objective === 'function') {
    try {
      const objective = await host.candidateCheckpoints.objective({ sessionId })
      objectiveRevision = objective.current.revision
    } catch {
      return null
    }
  }
  const listed = await host.candidateCheckpoints
    .list({ sessionId, objectiveRevision })
    .catch(() => null)
  if (!listed || listed.candidates.length === 0) {
    return null
  }
  const current =
    listed.candidates.find((candidate) => candidate.roles.includes('current')) ??
    listed.candidates.at(-1)
  if (!current) {
    return null
  }
  const preview = await host.candidateCheckpoints
    .preview({ sessionId, objectiveRevision, candidate: current.reference.candidate })
    .catch(() => null)
  if (!preview?.ok) {
    return `candidate ${current.reference.candidate} exists; its preview was refused (${preview?.reason ?? 'unavailable'})`
  }
  if (
    preview.reference.objectiveRevision !== objectiveRevision ||
    preview.reference.epoch !== listed.epoch
  ) {
    return `candidate ${preview.reference.candidate} is stale; refusing to preview it across revisions`
  }
  return `candidate ${preview.reference.candidate} would change ${preview.files.length} file(s)${preview.losses.length > 0 ? ` and lose the current content of ${preview.losses.length} file(s)` : ''}${preview.outstanding.length > 0 ? `; ${preview.outstanding.length} file(s) were changed by an unknown owner` : ''}`
}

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
      })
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
    progressMode: () => deps.piProgressMode?.() ?? 'off',
    progressUnverifiedMs: PI_PROGRESS_UNVERIFIED_MS,
    checkpointSnapshot: (sessionId) => piCheckpointSnapshot(context.host(), sessionId),
    onTrajectoryGrantChange: (listener) => {
      const observed = deps.traceObservation?.()
      return observed ? observed.onGrantChange(listener) : null
    },
    ...(deps.onPiProgressModeChanged
      ? { onProgressModeChanged: deps.onPiProgressModeChanged }
      : {}),
    consultAvailable: () => {
      const host = context.host()
      return host !== null && host.consults !== UNAVAILABLE_CONSULT_SERVICE
    },
    checkpointPreview: async (sessionId) => piCheckpointPreviewText(context.host(), sessionId),
    verificationPending: async (sessionId) => {
      const host = context.host()
      if (!host) {
        return null
      }
      let list
      try {
        list = await host.checkPlan.of(sessionId).current()
      } catch {
        return null
      }
      return list?.items.some((item) => item.status === 'pending') ?? false
    },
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
