import type { ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import { pipelineUsesRechecks, type PipelineDefinition } from '../domain/pipeline-schema'
import { pipelineUsesHandoffs } from '../domain/stage-sides'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import type { StoredDefinition } from '../library/definition-library'
import type { RunLaunchContext } from '../replay/run-evidence'
import { readPipelineStartingCommits } from './pipeline-startup'
import {
  createInitialStagesMap,
  STARTED_LATER_SKIP_REASON,
  type OneOffMetadata,
  type PipelineRunRecord
} from './run-state'
import { pipelineRunId, type PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import type { SkipFacts } from './skip-evaluator'
import { openNextEligibleStage, reportRunMilestone } from './stage-transitions'

export type PipelineApplyInput = {
  scopeId: string
  pipelineId: string
  /** A version of the pipeline already checked, used instead of reading the library again. */
  definition?: StoredDefinition
  operationId: string
  startStageId?: string
  goal?: string
  /** Refuses a workstream with no coordinator session, so a person's start never leaves a run nobody works on. */
  requireCoordinator?: boolean
  skipFacts?: SkipFacts
  oneOff?: OneOffMetadata | null
  launchContext?: RunLaunchContext
  preAcquired?: { snapshot: ScopeSnapshot; lease: NonNullable<PipelineRunRecord['lease']> }
}

function runGoal({ oneOff, goal }: PipelineApplyInput): string | null {
  const tracker = oneOff?.trackerRef?.id
  return (
    oneOff?.goal.trim() ||
    goal?.trim() ||
    (typeof tracker === 'string' && tracker ? `Resolve ${tracker}.` : null)
  )
}

/** Saves the applied run under an already acquired lease and tells the workstream; the caller rolls the lease back if this throws before the run is saved. */
export async function commitAppliedPipelineRun(
  deps: {
    runs: PipelineRunStore
    scope: WorkstreamsScopePort
    gates: GateExecutionPorts
    checkScopeProject?: (projectKey: string, snapshot: ScopeSnapshot) => Promise<void>
    nowMs: () => number
  },
  projectKey: string,
  input: PipelineApplyInput,
  definitionRecord: { stored: StoredDefinition; pinned: PipelineDefinition },
  snapshot: ScopeSnapshot,
  lease: NonNullable<PipelineRunRecord['lease']>
): Promise<PipelineRunRecord> {
  const storedDef = definitionRecord.stored
  const definition = structuredClone(definitionRecord.pinned)
  const nowIso = new Date(deps.nowMs()).toISOString()
  const runId = pipelineRunId(projectKey, snapshot.scopeId, input.operationId)
  const stages = createInitialStagesMap(definition)

  const startingCommitByMember = await readPipelineStartingCommits(deps, projectKey, {
    runId,
    snapshot,
    lease
  })

  // a repeated apply may have saved the run, and moved it on, while this one read Git.
  const saved = deps.runs.getRun(projectKey, runId)
  if (saved) {
    return saved
  }

  const run: PipelineRunRecord = {
    projectKey,
    runId,
    scopeId: snapshot.scopeId,
    pipelineId: storedDef.id,
    pipelineName: definition.name,
    definitionRevision: storedDef.revision,
    definitionDigest: storedDef.digest,
    definition,
    oneOff: input.oneOff ?? null,
    status: 'running',
    currentStageId: null,
    revision: 1,
    scopeEpoch: snapshot.lifecycleEpoch,
    membershipRevision: snapshot.membershipRevision,
    lease,
    stages,
    authorSessionIds: [],
    authorFamiliesByMember: {},
    ...(pipelineUsesHandoffs(definition)
      ? {
          handoffTask: {
            goal: runGoal(input),
            acceptanceCriteria: input.launchContext?.acceptanceCriteria ?? null
          }
        }
      : {}),
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    duplicateSignals: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
    archivedAt: null
  }

  const requirements = input.launchContext?.requirements
  // without a snapshot nobody approved what the IDs stand for.
  if (requirements?.snapshot && pipelineUsesRechecks(definition)) {
    run.requirements = requirements
  }

  const startIndex = input.startStageId
    ? Math.max(
        0,
        definition.stages.findIndex((s) => s.id === input.startStageId)
      )
    : 0

  for (let i = 0; i < startIndex; i++) {
    const s = run.stages[definition.stages[i]!.id]!
    s.status = 'skipped'
    s.skippedBy = 'user'
    s.skipReason = STARTED_LATER_SKIP_REASON
    s.finishedAt = nowIso
  }

  const nextStatus = openNextEligibleStage(
    run,
    startIndex,
    startingCommitByMember,
    input.skipFacts,
    nowIso
  )
  const committed = deps.runs.commitRun(run, 'absent', {
    launch: {
      members: snapshot.members,
      brief: input.oneOff?.goal ?? input.goal ?? null,
      context: input.launchContext ?? {}
    }
  })
  deps.runs.saveReceipt(
    projectKey,
    input.operationId,
    'engine.apply',
    'committed',
    { scopeId: snapshot.scopeId, pipelineId: input.pipelineId },
    { runId: committed.runId },
    deps.nowMs()
  )

  // Persist final record BEFORE releasing scope when all stages skipped (no orchestrator launch).
  if (nextStatus === 'completed' && committed.lease) {
    await deps.scope.release(projectKey, {
      operationId: `rel_${committed.runId}_all_skipped`,
      leaseId: committed.lease.leaseId,
      token: committed.lease.token,
      scopeId: committed.scopeId,
      outcome: 'finished',
      prUrl: null
    })
    return committed
  }

  const firstStage = committed.currentStageId
    ? definition.stages.find((stage) => stage.id === committed.currentStageId)
    : undefined
  await reportRunMilestone(
    deps.scope,
    committed,
    'pipeline-applied',
    input.goal
      ? `Applied pipeline ${definition.name}. The owner wants: ${input.goal}`
      : `Applied pipeline ${definition.name}`,
    {
      runId: committed.runId,
      pipelineName: definition.name,
      ...(firstStage ? { firstStage: firstStage.name } : {}),
      ...(input.goal ? { request: input.goal } : {})
    }
  )
  return committed
}
