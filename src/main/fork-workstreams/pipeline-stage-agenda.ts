import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { currentRunCoordinatorQuirkySessionId } from '../runtime/orchestration/db/runs/run-coordinator-quirky-session'
import type { OrchestrationDb } from '../runtime/orchestration/db'

const NO_PROGRESS = 'stage-session-no-progress'

export type StageNoProgress = { messageId: string; at: number; orchestratorSessionId: string }
export type PipelineStageAgenda = { oldestAt: number | null; noProgress: StageNoProgress | null }

function signalPayload(raw: string | null): { kind: string; subject?: unknown } | null {
  try {
    const payload: unknown = raw === null ? null : JSON.parse(raw)
    return payload &&
      typeof payload === 'object' &&
      'kind' in payload &&
      typeof payload.kind === 'string'
      ? { kind: payload.kind, subject: 'subject' in payload ? payload.subject : undefined }
      : null
  } catch {
    return null
  }
}

/** Reads the mailbox without creating or acknowledging a delivery. */
export function readPipelineStageAgenda(
  db: OrchestrationDb,
  workstream: Workstream
): PipelineStageAgenda {
  const agenda: PipelineStageAgenda = { oldestAt: null, noProgress: null }
  const run = workstream.pipelineRun
  const stageId = run?.currentStageId
  if (workstream.archivedAt !== null || run?.status !== 'running' || !stageId) {
    return agenda
  }
  const stage = run.stages[stageId]
  const appliedAt = Date.parse(run.appliedAt)
  const orchestrationRun = db.getRun(workstream.runId)
  const ownerSession =
    orchestrationRun?.workstream_id === workstream.id
      ? currentRunCoordinatorQuirkySessionId(orchestrationRun)
      : null
  const address = `run:${workstream.runId}`
  for (const row of db.getUnreadMessages(address, ['workstream_signal'])) {
    const signal = signalPayload(row.payload)
    const at = Date.parse(row.created_at)
    if (!signal || !Number.isFinite(at)) {
      continue
    }
    if (signal.kind === NO_PROGRESS) {
      if (
        ownerSession === null ||
        ownerSession !== workstream.orchestrator.agentSessionId ||
        row.run_id !== workstream.runId ||
        row.from_handle !== `workstream:${workstream.id}` ||
        row.delivery_contract !== 'current_delivery' ||
        row.priority !== 'high' ||
        at < Math.floor(appliedAt / 1000) * 1000 ||
        (stage?.status !== 'open' && stage?.status !== 'in-round') ||
        !stage.sessions.some(
          (binding) =>
            binding.endedAt === null &&
            (binding.round ?? 0) === stage.round &&
            signal.subject === `${stageId}:${stage.round}:${binding.sessionId}` &&
            at >= Math.floor(Date.parse(binding.startedAt) / 1000) * 1000
        )
      ) {
        continue
      }
      if (agenda.noProgress === null || at < agenda.noProgress.at) {
        agenda.noProgress = { messageId: row.id, at, orchestratorSessionId: ownerSession }
      }
    } else if (signal.kind.startsWith('stage-') || signal.kind.startsWith('pipeline-')) {
      if (agenda.oldestAt === null || at < agenda.oldestAt) {
        agenda.oldestAt = at
      }
    }
  }
  return agenda
}
