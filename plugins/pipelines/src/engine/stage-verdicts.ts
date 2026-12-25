import { sha256Hex } from '../store/pipelines-db'
import type { PipelineStage } from '../domain/pipeline-schema'
import { findingName, storeFindings, type ReportedFinding } from '../replay/reported-findings'
import { reviewKey } from '../replay/stage-records'
import { declaredReporter } from './reviewer-report-id'
import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { findingsSignature } from './skip-evaluator'
import { fileStageDecision } from './stage-decision-filing'
import { noteReport } from './unconfirmed-start'

export type StageVerdictDeps = {
  runs: PipelineRunStore
  scope: WorkstreamsScopePort
  nowIso: () => string
}

/**
 * Saves one reviewer verdict per named workspace in a single run commit, then applies the
 * stage's no-progress and round-cap rules once for the whole call.
 */
export async function commitStageVerdicts(
  deps: StageVerdictDeps,
  run: PipelineRunRecord,
  input: {
    stageId: string
    bySessionId: string
    status: 'pass' | 'fail'
    findingKeys?: readonly ReportedFinding[]
    summary?: string
    relayed?: boolean
    members: { memberKey: string; reviewedHeadOid: string | null }[]
    independenceUnchecked: boolean
    handoffId?: string
  }
): Promise<{ roundEnded: boolean; decisionId: string | null }> {
  if (run.currentStageId !== input.stageId) {
    throw new Error('stage_not_current')
  }
  const stage = stageById(run, input.stageId)
  const stageState = run.stages[input.stageId]!
  // a verdict landing mid-check would make advanceStage discard its result and leave the stage stuck.
  if (stageState.status === 'checking-gate') {
    throw new Error('stage_gate_in_progress')
  }
  const expectedRevision = run.revision
  const reported = input.findingKeys ?? []
  const keys = reported.map(findingName)
  const reporter = input.handoffId ? declaredReporter(run, stage.id, input.handoffId) : {}
  noteReport(stageState, reporter.handoffId)
  for (const member of input.members) {
    stageState.verdicts.push({
      round: stageState.round,
      memberKey: member.memberKey,
      status: input.status,
      bySessionId: input.bySessionId,
      relayed: input.relayed ?? false,
      reviewedHeadOid: member.reviewedHeadOid,
      findingKeys: keys,
      summary: input.summary ?? '',
      at: deps.nowIso(),
      attempt: stageState.attempts + 1,
      findings: storeFindings(
        deps.runs.replay.artifacts,
        {
          projectKey: run.projectKey,
          runId: run.runId,
          key: reviewKey(run.runId, stage.id, stageState.verdicts.length)
        },
        reported
      ),
      ...(input.independenceUnchecked ? { independenceUnchecked: true } : {}),
      ...reporter
    })
  }

  let capReason: string | null = null
  if (input.status === 'fail' && stage.rounds) {
    const sig = verdictFailSignature(
      input.members.map((member) => member.memberKey),
      keys
    )
    if (
      stage.rounds.stopOnNoProgress &&
      keys.length > 0 &&
      stageState.lastFailFindingsSignature === sig
    ) {
      capReason = 'no-progress'
    }
    stageState.lastFailFindingsSignature = sig
    if (stageState.round + 1 >= stage.rounds.max + stageState.extraRounds) {
      capReason = capReason ?? 'round-cap'
    }
  }

  run.revision += 1
  run.updatedAt = deps.nowIso()
  deps.runs.commitRun(run, expectedRevision)

  if (capReason) {
    const decisionId = await fileStageDecision(
      deps.runs,
      deps.scope,
      run,
      stage,
      'round-cap',
      capReason === 'no-progress'
        ? 'Review findings repeated without progress.'
        : 'Maximum review rounds reached.',
      [],
      deps.nowIso()
    )
    return { roundEnded: true, decisionId }
  }
  return { roundEnded: false, decisionId: null }
}

function stageById(run: PipelineRunRecord, stageId: string): PipelineStage {
  const stage = run.definition.stages.find((s) => s.id === stageId)
  if (!stage) {
    throw new Error(`unknown_stage:${stageId}`)
  }
  return stage
}

function verdictFailSignature(
  memberKeys: readonly string[],
  findingKeys: readonly string[]
): string {
  return sha256Hex(
    JSON.stringify({
      members: [...new Set(memberKeys)].sort(),
      findings: findingsSignature(findingKeys)
    })
  )
}
