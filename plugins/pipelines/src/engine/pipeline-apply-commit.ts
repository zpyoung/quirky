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
  type PipelineRunRecord,
  type StageRunState
} from './run-state'
import { pipelineRunId, type PipelineRunStore } from './run-store'
import { createSkipFactCollector, readFreshScopeSnapshot } from './skip-facts'
import type { WorkstreamsScopePort } from './scope-port'
import type { SkipFacts } from './skip-evaluator'
import {
  openNextEligibleStage,
  openNextEligibleStageWithSkips,
  reportRunMilestone
} from './stage-transitions'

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
  /**
   * The run being switched away from. Earlier stages it passed, matched by stage name, are
   * preserved as passed (handoff, outputs and locked test included) when that proof is still
   * safe to carry; sessions and gate evidence are never carried. Ignored unless it is the
   * same project and scope at the same lifecycle epoch as the snapshot being applied.
   */
  previousRun?: PipelineRunRecord
  oneOff?: OneOffMetadata | null
  launchContext?: RunLaunchContext
  preAcquired?: { snapshot: ScopeSnapshot; lease: NonNullable<PipelineRunRecord['lease']> }
}

/**
 * Whether a passed stage's proof may be carried into a switched run. A stage with a live
 * session (its agent may still change the workspace), broken proof, or applicability that no
 * longer certifies a gate pass is not safe to carry. Sessions themselves are never carried.
 */
export function isSafelyPreservablePassedStage(state: StageRunState): boolean {
  if (state.status !== 'passed') {
    return false
  }
  if (state.sessions.some((session) => session.endedAt === null)) {
    return false
  }
  if ((state.brokenProof?.length ?? 0) > 0) {
    return false
  }
  const applicability = Object.values(state.applicability ?? {})
  if (applicability.some((entry) => entry.applicability === 'stale')) {
    return false
  }
  if (
    state.passedBy === 'gate' &&
    applicability.some((entry) => entry.applicability !== 'applies')
  ) {
    return false
  }
  return true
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

  const previous = input.previousRun
  const canPreserve =
    previous !== undefined &&
    previous.projectKey === projectKey &&
    previous.scopeId === snapshot.scopeId &&
    previous.scopeEpoch === snapshot.lifecycleEpoch &&
    previous.runId !== runId
  const preservedByName = new Map<string, StageRunState>()
  if (canPreserve && previous) {
    for (const oldStage of previous.definition.stages) {
      const oldState = previous.stages[oldStage.id]
      if (oldState && isSafelyPreservablePassedStage(oldState)) {
        preservedByName.set(oldStage.name, oldState)
      }
    }
  }

  for (let i = 0; i < startIndex; i++) {
    const s = run.stages[definition.stages[i]!.id]!
    const matched = preservedByName.get(definition.stages[i]!.name)
    if (matched) {
      s.status = 'passed'
      s.passedBy = matched.passedBy ?? 'gate'
      s.handoffNote = matched.handoffNote
      s.outputs = { ...matched.outputs }
      s.declaredTest = matched.declaredTest ? { ...matched.declaredTest } : null
      const locked = matched.lockedTest
      const currentCommit = locked ? startingCommitByMember[locked.memberKey] : undefined
      s.lockedTest =
        locked && !(currentCommit && locked.commitOid && currentCommit !== locked.commitOid)
          ? { ...locked }
          : null
      s.reproTestModifiedByFix = matched.reproTestModifiedByFix
      s.openedAt = matched.openedAt
      s.finishedAt = matched.finishedAt ?? nowIso
    } else {
      s.status = 'skipped'
      s.skippedBy = 'user'
      s.skipReason = STARTED_LATER_SKIP_REASON
      s.finishedAt = nowIso
    }
  }

  let nextStatus: 'running' | 'completed'
  if (input.skipFacts) {
    nextStatus = openNextEligibleStage(
      run,
      startIndex,
      startingCommitByMember,
      input.skipFacts,
      nowIso
    )
  } else if (
    definition.stages[startIndex] !== undefined &&
    !definition.stages[startIndex]!.required &&
    definition.stages[startIndex]!.skipConditions.length > 0
  ) {
    const fresh = await readFreshScopeSnapshot(deps.scope, run)
    if (fresh) {
      const backup = structuredClone(run)
      const collector = createSkipFactCollector({
        run,
        members: fresh.members,
        gates: deps.gates,
        operationSalt: `${runId}:apply:${input.operationId}`
      })
      nextStatus = await openNextEligibleStageWithSkips(
        run,
        startIndex,
        startingCommitByMember,
        (stage) => collector.evaluateStage(stage),
        nowIso
      )
      // a repeated apply may have saved the run while the host facts were read.
      const savedAfterSkips = deps.runs.getRun(projectKey, runId)
      if (savedAfterSkips) {
        return savedAfterSkips
      }
      const freshAfter = await readFreshScopeSnapshot(deps.scope, run)
      if (!freshAfter) {
        Object.assign(run, backup)
        nextStatus = openNextEligibleStage(
          run,
          startIndex,
          startingCommitByMember,
          undefined,
          nowIso
        )
      }
    } else {
      nextStatus = openNextEligibleStage(run, startIndex, startingCommitByMember, undefined, nowIso)
    }
  } else {
    nextStatus = openNextEligibleStage(run, startIndex, startingCommitByMember, undefined, nowIso)
  }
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
