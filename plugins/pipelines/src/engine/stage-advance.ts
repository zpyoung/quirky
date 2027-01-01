import type { RefereeProvider } from '@quirky/plugin-sdk/referee'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { usesMemberTestCommands } from '../gates/gate-member-results'
import { resolveMemberTestCommands } from '../gates/member-test-commands'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import { lockTest } from '../gates/locked-test'
import type { TestCommandOverrides } from '../library/test-command-overrides'
import type { DeclaredTest, PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { readStageSkips } from './skip-facts'
import { sendStageFiling } from './stage-decision-filing'
import { unresolvedStageLaunch } from './stage-launch-intent'
import {
  applyStageProof,
  holdsAfterCheck,
  markSeenCommits,
  observeStageProof,
  type StageObservations
} from './stage-proof'
import {
  closeInterruptedRechecks,
  evaluationAfterRechecks,
  recheckAcceptedProof
} from './stage-recheck'
import { commitGateEvaluation } from './stage-transitions'

export type StageAdvanceInput = {
  runId: string
  stageId: string
  declaredTest?: DeclaredTest
  lockedTestContents?: string
  handoffNote?: string
  /** The handoff the reporting session was started with. */
  handoffId?: string
  /** A person asks for this check, so the stage's agent never hears its result. */
  askedByPerson?: true
}

export type StageAdvanceResult = {
  outcome: 'passed' | 'failed' | 'needs-approval' | 'check-error' | 'stale-discarded'
  run: PipelineRunRecord | null
  /** Why earlier proof keeps this stage from passing. */
  message?: string
}

// module-level because every command builds its own engine; empty again after a worker restart.
const runningChecks = new Set<string>()

export function isStageCheckRunning(projectKey: string, runId: string): boolean {
  return runningChecks.has(JSON.stringify([projectKey, runId]))
}

/** Reopens a stage whose check will never record a result, keeping which commits it saw. */
function releaseGate(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stage: PipelineStage,
  nowIso: string,
  observed?: StageObservations
): void {
  const latest = runs.getRun(run.projectKey, run.runId)
  if (latest?.status !== 'running') {
    return
  }
  const expected = latest.revision
  const marked = !!observed && markSeenCommits(latest, observed)
  const state = latest.stages[stage.id]
  if (state?.status === 'checking-gate') {
    state.status = stage.rounds ? 'in-round' : 'open'
  } else if (!marked) {
    return
  }
  latest.revision += 1
  latest.updatedAt = nowIso
  runs.commitRun(latest, expected)
}

/** An unconfirmed agent may be running, so moving on could leave two agents alive for one run. */
export function isStageAgentUnproven(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stageId: string
): boolean {
  return run.oneOff !== null && unresolvedStageLaunch(runs, run, stageId) !== null
}

function requireConfirmedAgent(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stageId: string
): void {
  if (isStageAgentUnproven(runs, run, stageId)) {
    throw new Error(
      'stage_worker_unconfirmed: Quirky has not confirmed the agent for this stage. Check Agent sessions, or stop this run.'
    )
  }
}

/**
 * Runs the current stage's gate and commits the result only if the run, stage, round, attempt and
 * scope it started from are all unchanged (#1012).
 */
export async function advanceCurrentStage(
  deps: {
    runs: PipelineRunStore
    scope: WorkstreamsScopePort
    gates: GateExecutionPorts
    testCommands: Pick<TestCommandOverrides, 'list'>
    nowIso: () => string
    refereeProvider?: RefereeProvider
  },
  initial: PipelineRunRecord,
  stage: PipelineStage,
  input: StageAdvanceInput
): Promise<StageAdvanceResult> {
  const { runs, scope } = deps
  const { projectKey, runId } = initial
  const current = (): PipelineRunRecord | null => runs.getRun(projectKey, runId)
  const initialStage = initial.stages[stage.id]!
  if (initialStage.decisions.some((decision) => decision.state === 'pending')) {
    return { outcome: 'needs-approval', run: initial }
  }
  if (initialStage.filing) {
    await sendStageFiling(runs, scope, initial, stage, initialStage.filing, deps.nowIso())
    return { outcome: 'needs-approval', run: current() }
  }
  const checkKey = JSON.stringify([projectKey, runId])
  if (initialStage.status === 'checking-gate') {
    if (runningChecks.has(checkKey)) {
      throw new Error('stage_gate_in_progress')
    }
    // the background job asks for an unconfirmed agent again only on an open stage. Any other stage
    // stays cut off until its next check begins, so a failure before that hides nothing.
    if (isStageAgentUnproven(runs, initial, stage.id)) {
      releaseGate(runs, initial, stage, deps.nowIso())
    }
  }
  requireConfirmedAgent(runs, initial, stage.id)

  const fetched = await scope.get(projectKey, initial.scopeId)
  const testCommands =
    fetched.found && usesMemberTestCommands(stage.gate)
      ? await resolveMemberTestCommands(
          {
            scope,
            overrides: deps.testCommands,
            readWorkspaceState: scopeGateExecution(initial, deps.gates).readWorkspaceState
          },
          projectKey,
          fetched.snapshot.members,
          (member) => ({ kind: 'member', scopeId: initial.scopeId, memberKey: member.memberKey })
        )
      : null
  const run = current()
  if (!run || run.status !== 'running' || run.revision !== initial.revision) {
    if (run?.status === 'running' && runningChecks.has(checkKey)) {
      throw new Error('stage_gate_in_progress')
    }
    return { outcome: 'stale-discarded', run }
  }
  if (
    !fetched.found ||
    !fetched.snapshot.active ||
    fetched.snapshot.lifecycleEpoch !== run.scopeEpoch
  ) {
    return { outcome: 'stale-discarded', run }
  }
  // saving a launch leaves the run's revision alone, so look again now that nothing awaits.
  requireConfirmedAgent(runs, run, stage.id)

  const state = run.stages[stage.id]!
  const preRevision = run.revision
  run.membershipRevision = fetched.snapshot.membershipRevision
  if (input.declaredTest) {
    state.declaredTest = input.declaredTest
    if (
      stage.gate.kind === 'evidence' &&
      stage.gate.check === 'fails-at-base-passes-now' &&
      input.lockedTestContents !== undefined
    ) {
      state.lockedTest = lockTest(
        input.declaredTest,
        input.lockedTestContents,
        fetched.snapshot.members,
        state.startingCommitByMember
      )
    }
  }
  if (input.lockedTestContents !== undefined && state.declaredTest) {
    state.declaredTest = { ...state.declaredTest, contents: input.lockedTestContents }
  }
  if (testCommands) {
    state.testCommands = testCommands
  }
  closeInterruptedRechecks(run, deps.nowIso())
  state.handoffNote = input.handoffNote ?? (state.pendingHandoff ? state.handoffNote : null)
  delete state.pendingHandoff
  state.status = 'checking-gate'
  if (input.askedByPerson) {
    const { sessions, attempts } = state
    state.unreportedCheck = { at: deps.nowIso(), sessions: sessions.length, attempts }
  } else {
    delete state.unreportedCheck
  }
  run.revision += 1
  run.updatedAt = deps.nowIso()
  runs.commitRun(run, preRevision)

  const origin = {
    runRevision: run.revision,
    scopeEpoch: run.scopeEpoch,
    membershipRevision: run.membershipRevision,
    attempt: state.attempts,
    round: state.round
  }
  runningChecks.add(checkKey)
  let checking = true
  let seen: StageObservations | undefined
  const isUnchanged = (latest: PipelineRunRecord): boolean => {
    const latestStage = latest.stages[stage.id]
    return (
      latest.status === 'running' &&
      latest.revision === origin.runRevision &&
      latest.scopeEpoch === origin.scopeEpoch &&
      latest.membershipRevision === origin.membershipRevision &&
      latest.currentStageId === stage.id &&
      latestStage?.status === 'checking-gate' &&
      latestStage.attempts === origin.attempt &&
      latestStage.round === origin.round
    )
  }
  const hasSameScope = async (): Promise<boolean> => {
    const now = await scope.get(projectKey, run.scopeId)
    return (
      now.found &&
      now.snapshot.active &&
      now.snapshot.lifecycleEpoch === origin.scopeEpoch &&
      now.snapshot.membershipRevision === origin.membershipRevision
    )
  }
  try {
    const checked = await observeStageProof(
      run,
      stage,
      fetched.snapshot.members,
      deps.gates,
      runs.replay.keepsContent(projectKey)
    )
    const { outputs } = checked
    let { evaluation, observed } = checked
    seen = observed
    const rechecked = holdsAfterCheck(evaluation, observed)
      ? await recheckAcceptedProof(
          {
            runs,
            gates: deps.gates,
            nowIso: deps.nowIso,
            isCurrent: isUnchanged,
            hasSameScope
          },
          run,
          stage,
          fetched.snapshot.members,
          observed.after
        )
      : null
    if (rechecked && rechecked !== 'late') {
      observed = {
        ...observed,
        after: rechecked.after,
        noted: [...observed.noted, observed.after]
      }
      seen = observed
    }
    const nextIndex = run.definition.stages.findIndex(({ id }) => id === stage.id) + 1
    const skips =
      evaluation.outcome === 'passed' && rechecked !== 'late'
        ? await readStageSkips(
            { scope, gates: deps.gates },
            run,
            nextIndex,
            `${runId}:gate:${origin.runRevision}:${stage.id}`
          )
        : undefined
    const isSameScope = await hasSameScope()
    // no await from this read to the commit, so nothing can move the run in between.
    const latest = current()
    if (rechecked === 'late' || !latest || !isSameScope || !isUnchanged(latest)) {
      releaseGate(runs, run, stage, deps.nowIso(), observed)
      return { outcome: 'stale-discarded', run: current() }
    }
    let message: string | null = null
    if (rechecked) {
      ;({ evaluation, message } = evaluationAfterRechecks(latest, stage, evaluation, rechecked))
    }
    const accepted = applyStageProof(
      latest,
      stage,
      evaluation,
      observed,
      fetched.snapshot.members,
      deps.nowIso(),
      rechecked ? [...rechecked.asks, ...rechecked.broken] : []
    )
    // the commit ends the check; a later advance of this run may start while this one still reports.
    checking = false
    runningChecks.delete(checkKey)
    const committed = await commitGateEvaluation({
      runs,
      scope,
      run: latest,
      stage,
      ...accepted,
      outputs,
      skips,
      expectedRevision: origin.runRevision,
      nowIso: deps.nowIso(),
      refereeProvider: deps.refereeProvider
    })
    return message ? { ...committed, message } : committed
  } catch (error) {
    if (checking) {
      try {
        releaseGate(runs, run, stage, deps.nowIso(), seen)
      } catch {
        // the caller needs the original error; the next advance reopens the stage.
      }
    }
    throw error
  } finally {
    if (checking) {
      runningChecks.delete(checkKey)
    }
  }
}
