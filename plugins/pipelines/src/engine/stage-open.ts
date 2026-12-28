import type { PipelineStage } from '../domain/pipeline-schema'
import type { SkipConditionMatch } from './skip-facts'
import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { evaluateSkipCondition, type SkipFacts } from './skip-evaluator'

const LIAISON_MIRRORED_KINDS: Record<string, true> = {
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-orchestrator-unresponsive': true
}

/** Per-stage skip outcomes, already evaluated; a missing or null entry means the stage stays. */
export type SkipStageResults = Map<string, { met: boolean; reason: string } | null>

export function openNextEligibleStage(
  run: PipelineRunRecord,
  fromIndex: number,
  startingCommitByMember: Record<string, string>,
  skipFacts: SkipFacts | SkipStageResults | undefined,
  nowIso: string
): 'running' | 'completed' {
  for (let i = fromIndex; i < run.definition.stages.length; i++) {
    const stage = run.definition.stages[i]!
    const st = run.stages[stage.id]!
    st.startingCommitByMember = { ...startingCommitByMember }
    if (skipFacts && stage.skipConditions.length > 0 && !stage.required) {
      const matched =
        skipFacts instanceof Map
          ? skipFacts.get(stage.id)
          : stage.skipConditions.map((c) => evaluateSkipCondition(c, skipFacts)).find((r) => r.met)
      if (matched) {
        st.status = 'skipped'
        st.skippedBy = 'condition'
        st.skipReason = matched.reason
        st.finishedAt = nowIso
        continue
      }
    }
    st.status = stage.rounds ? 'in-round' : 'open'
    st.openedAt = nowIso
    run.currentStageId = stage.id
    return 'running'
  }
  run.currentStageId = null
  run.status = 'completed'
  run.finishedAt = nowIso
  if (run.oneOff) {
    run.oneOff.outcome = 'finished'
    run.archivedAt = nowIso
  }
  return 'completed'
}

/**
 * Opens the next stage, evaluating each candidate's skip conditions lazily in order and
 * stopping at the first stage that stays. Required stages are never evaluated or skipped.
 */
export async function openNextEligibleStageWithSkips(
  run: PipelineRunRecord,
  fromIndex: number,
  startingCommitByMember: Record<string, string>,
  evaluateSkip: (stage: PipelineStage) => Promise<SkipConditionMatch | null>,
  nowIso: string
): Promise<'running' | 'completed'> {
  const results: SkipStageResults = new Map()
  for (let i = fromIndex; i < run.definition.stages.length; i++) {
    const stage = run.definition.stages[i]!
    if (stage.required || !stage.skipConditions.length) {
      break
    }
    const match = await evaluateSkip(stage)
    if (!match) {
      break
    }
    results.set(stage.id, match)
  }
  return openNextEligibleStage(run, fromIndex, startingCommitByMember, results, nowIso)
}

export async function reportRunMilestone(
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  kind: string,
  summary: string,
  payload?: Record<string, string>
): Promise<void> {
  if (!run.lease) {
    return
  }
  await scope.report(run.projectKey, {
    ...(payload ? { payload } : {}),
    operationId: `rep_${run.runId}_${run.revision}_${kind}`,
    leaseId: run.lease.leaseId,
    token: run.lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    kind,
    summary,
    subject: run.currentStageId,
    mirrorToLiaison: Object.hasOwn(LIAISON_MIRRORED_KINDS, kind)
  })
}

export async function finalizeTerminalRun(
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  runs: PipelineRunStore
): Promise<void> {
  if (!run.lease) {
    return
  }
  const outcome = run.oneOff?.outcome ?? (run.status === 'completed' ? 'finished' : 'stopped')
  await reportRunMilestone(
    scope,
    run,
    outcome === 'finished' ? 'pipeline-complete' : 'pipeline-stopped',
    outcome === 'finished' ? `Completed ${run.pipelineName}` : `Stopped ${run.pipelineName}`
  ).catch(() => {})
  const released = await scope
    .release(run.projectKey, {
      operationId: `rel_${run.runId}_${outcome}`,
      leaseId: run.lease.leaseId,
      token: run.lease.token,
      scopeId: run.scopeId,
      outcome,
      prUrl: run.oneOff?.prUrl ?? null
    })
    .catch(() => null)
  // left pending, it is retried behind the runs that haven't been tried since.
  const status = released && released.status !== 'refused' ? 'completed' : 'pending'
  runs.saveReceipt(run.projectKey, run.runId, 'engine.finalize', status, {}, null, Date.now())
}
