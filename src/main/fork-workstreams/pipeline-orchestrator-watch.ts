import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PendingOrchestratorQuestion } from './pipeline-orchestrator-question'
import type { PipelineStageAgenda, StageNoProgress } from './pipeline-stage-agenda'
import type { WorkstreamSignal } from './workstream-service-ports'

export const ORCHESTRATOR_REWAKE_MS = 10 * 60_000
export const ORCHESTRATOR_UNRESPONSIVE_MS = 10 * 60_000

export type PipelineOrchestratorWatchDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
  }
  readStageAgenda: (workstream: Workstream) => PipelineStageAgenda
  isOrchestratorWorking: (workstream: Workstream) => Promise<boolean> | boolean
  readOrchestratorQuestion?: (workstream: Workstream) => PendingOrchestratorQuestion | null
  isQuietOnNoProgress?: (workstream: Workstream, since: number) => boolean
  fenceOrchestratorMailbox: (runId: string) => Promise<void> | void
  notifyOrchestratorUnresponsive?: (
    workstream: Workstream,
    stage: PipelineStage,
    question?: PendingOrchestratorQuestion
  ) => void
  notifyNoProgress?: (workstream: Workstream, stage: PipelineStage, signal: StageNoProgress) => void
  dismissOrchestratorUnresponsiveNotice?: (workstreamId: string) => void
}

export class PipelineOrchestratorWatch {
  private readonly notices = new Map<string, string>()

  constructor(private readonly deps: PipelineOrchestratorWatchDeps) {}

  dismiss(workstreamId: string): void {
    if (this.notices.delete(workstreamId)) {
      this.deps.dismissOrchestratorUnresponsiveNotice?.(workstreamId)
    }
  }

  prune(activeIds: Set<string>): void {
    for (const workstreamId of this.notices.keys()) {
      if (!activeIds.has(workstreamId)) {
        this.dismiss(workstreamId)
      }
    }
  }

  async acknowledge(workstreamId: string, now: number): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run || (run.rewakeSentAt === null && run.orchestratorUnresponsiveSince === null)) {
      return
    }
    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      if (draft.pipelineRun?.id === run.id) {
        draft.pipelineRun.rewakeSentAt = null
        draft.pipelineRun.orchestratorUnresponsiveSince = null
        draft.pipelineRun.updatedAt = new Date(now).toISOString()
      }
    })
    this.deps.dismissOrchestratorUnresponsiveNotice?.(workstreamId)
  }

  async check(
    workstream: Workstream,
    stage: PipelineStage,
    now: number,
    emit: (
      signal: WorkstreamSignal & { kind: 'stage-rewake' | 'stage-orchestrator-unresponsive' }
    ) => void
  ): Promise<void> {
    const current = this.deps.workstreams.get(workstream.id).workstream
    const run = current.pipelineRun
    if (
      current.archivedAt !== null ||
      run?.id !== workstream.pipelineRun?.id ||
      run?.status !== 'running' ||
      run.currentStageId !== stage.id
    ) {
      this.dismiss(workstream.id)
      return
    }
    const { oldestAt, noProgress } = this.deps.readStageAgenda(current)
    const unreadAt =
      noProgress && (oldestAt === null || noProgress.at < oldestAt) ? noProgress.at : oldestAt
    if (unreadAt === null) {
      this.dismiss(workstream.id)
      await this.acknowledge(workstream.id, now)
      return
    }

    const question = this.deps.readOrchestratorQuestion?.(current)
    if (question) {
      const key = JSON.stringify([run.id, stage.id, question.sessionId, question.promptId])
      this.showWhenDue(current.id, key, now - unreadAt >= ORCHESTRATOR_REWAKE_MS, () =>
        this.deps.notifyOrchestratorUnresponsive?.(current, stage, question)
      )
      return
    }

    if (noProgress) {
      const key = JSON.stringify([
        run.id,
        stage.id,
        noProgress.orchestratorSessionId,
        noProgress.messageId
      ])
      const due =
        now - noProgress.at >= ORCHESTRATOR_REWAKE_MS &&
        this.deps.isQuietOnNoProgress?.(current, now - ORCHESTRATOR_REWAKE_MS) === true
      this.showWhenDue(current.id, key, due, () =>
        this.deps.notifyNoProgress?.(current, stage, noProgress)
      )
      return
    }
    this.dismiss(workstream.id)

    if (oldestAt === null || (await this.deps.isOrchestratorWorking(current))) {
      return
    }
    const at = new Date(now).toISOString()
    if (run.rewakeSentAt === null) {
      if (now - oldestAt >= ORCHESTRATOR_REWAKE_MS) {
        await this.deps.fenceOrchestratorMailbox(workstream.runId)
        await this.deps.workstreams.mutate(workstream.id, (draft) => {
          if (draft.pipelineRun?.id === run.id) {
            draft.pipelineRun.rewakeSentAt = at
            draft.pipelineRun.updatedAt = at
          }
        })
        emit({
          kind: 'stage-rewake',
          subject: `${run.id}:rewake`,
          summary: `Re-waking orchestrator for ${stage.name} (unread signals waiting since ${new Date(oldestAt).toISOString()})`
        })
      }
    } else if (
      run.orchestratorUnresponsiveSince === null &&
      now - Date.parse(run.rewakeSentAt) >= ORCHESTRATOR_UNRESPONSIVE_MS
    ) {
      const updated = await this.deps.workstreams.mutate(workstream.id, (draft) => {
        if (draft.pipelineRun?.id === run.id) {
          draft.pipelineRun.orchestratorUnresponsiveSince = at
          draft.pipelineRun.updatedAt = at
        }
      })
      this.deps.notifyOrchestratorUnresponsive?.(updated, stage)
      emit({
        kind: 'stage-orchestrator-unresponsive',
        subject: `${stage.id}:${run.stages[stage.id]?.round ?? 0}`,
        summary: `Orchestrator is unresponsive on ${stage.name} after re-wake`
      })
    }
  }

  private showWhenDue(workstreamId: string, key: string, due: boolean, show: () => void): void {
    const prior = this.notices.get(workstreamId)
    if (!due || prior !== key) {
      this.dismiss(workstreamId)
    }
    if (due && prior !== key) {
      this.notices.set(workstreamId, key)
      show()
    }
  }
}
