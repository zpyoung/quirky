import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { lockDeclaredTest } from '../gates/locked-test'
import type { PipelineRunRecord, StageDecisionKind } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { createSkipFactCollector, readFreshScopeSnapshot } from './skip-facts'
import { recordFiledDecision } from './stage-decision-filing'
import { applyAnsweredProof, type AnsweredInputs } from './stage-answer-proof'
import { abandonUnconfirmedStart } from './unconfirmed-start'
import {
  openNextEligibleStage,
  openNextEligibleStageWithSkips,
  type SkipStageResults
} from './stage-open'

export { commitGateEvaluation } from './gate-commit'
export { finalizeTerminalRun, reportRunMilestone } from './stage-open'
export { openNextEligibleStage, openNextEligibleStageWithSkips, type SkipStageResults }

/** On a stage with a handoff, a written answer to a limit allows one more, or no agent could act on it. */
const WRITTEN_ANSWER_ALLOWS: Partial<Record<StageDecisionKind, string>> = {
  'attempts-exhausted': 'keep-trying',
  'rechecks-exhausted': 'retry',
  'relaunches-exhausted': 'allow-more'
}

type SettledOutcome = { code: 'applied' | 'ignored' | 'input-changed'; advancesFrom: number | null }

function settleDecision(
  run: PipelineRunRecord,
  stage: PipelineStage,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>,
  nowIso: string,
  answered: AnsweredInputs = { members: [], reads: new Map() }
): SettledOutcome {
  if (event.lifecycleEpoch !== run.scopeEpoch) {
    return { code: 'ignored', advancesFrom: null }
  }
  const stageState = run.stages[stage.id]!
  // the answer can arrive before the filing reply, or instead of a lost one.
  const filed = stageState.filing?.decision.correlationId === event.correlationId
  if (filed) {
    recordFiledDecision(run, stageState, event.decisionId)
  }
  const dec = stageState.decisions.find(
    (d) => d.decisionId === event.decisionId && d.state === 'pending'
  )
  if (!dec || ((stage.required || dec.covers?.length) && event.settledBy === 'liaison')) {
    return { code: filed ? 'applied' : 'ignored', advancesFrom: null }
  }
  dec.state = 'settled'
  dec.by = event.actor ?? event.settledBy
  dec.optionId = event.optionId
  dec.settledAt = nowIso
  dec.settledBy = event.settledBy
  dec.sessionsWhenSettled = stageState.sessions.length
  if (stageState.startingHandoff?.unanswered) {
    dec.startWhenSettled = stageState.startingHandoff.id
  }
  if (dec.kind === 'handoff-paused') {
    abandonUnconfirmedStart(stageState, 'owner-told')
  }
  const reply = event.text?.trim()
  if (reply) {
    dec.reply = reply
  }

  for (const other of stageState.decisions) {
    if (other.state === 'pending') {
      other.state = 'withdrawn'
    }
  }

  let advancesFrom: number | null = null
  const opt =
    event.optionId ?? (stageUsesHandoffs(stage) ? WRITTEN_ANSWER_ALLOWS[dec.kind] : undefined)
  if (
    (opt === 'approve' || opt === 'accept' || opt === 'skip') &&
    applyAnsweredProof(run, stage, dec, answered, nowIso) === 'input-changed'
  ) {
    return { code: 'input-changed', advancesFrom: null }
  }
  if (opt === 'approve' || opt === 'accept') {
    // an owner can pass a reproduction whose check was unavailable; the fix still needs its test.
    if (opt === 'approve') {
      lockDeclaredTest(run, stage)
    }
    stageState.status = 'passed'
    stageState.passedBy = opt === 'approve' ? 'approved' : 'accepted'
    stageState.finishedAt = nowIso
    const idx = run.definition.stages.findIndex((s) => s.id === stage.id)
    advancesFrom = idx + 1
  } else if (opt === 'skip') {
    stageState.status = 'skipped'
    stageState.skippedBy = event.settledBy === 'liaison' ? 'liaison' : 'user'
    stageState.skipReason = event.text ?? 'Skipped by decision'
    stageState.finishedAt = nowIso
    const idx = run.definition.stages.findIndex((s) => s.id === stage.id)
    advancesFrom = idx + 1
  } else if (opt === 'stop') {
    run.status = 'stopped'
    run.finishedAt = nowIso
    if (run.oneOff) {
      run.oneOff.outcome = 'stopped'
      run.archivedAt = nowIso
    }
  } else if (opt === 'more-rounds') {
    stageState.extraRounds += 1
    stageState.round += 1
    stageState.status = 'in-round'
  } else if (opt === 'keep-trying' || opt === 'retry') {
    stageState.extraAttempts += 1
    stageState.consecutiveCheckErrors = 0
    stageState.status = stage.rounds ? 'in-round' : 'open'
    for (const { id, recheck } of run.definition.stages) {
      if (recheck && dec.kind === 'rechecks-exhausted' && dec.covers?.includes(id)) {
        const checked = run.stages[id]!
        checked.extraRechecks = (checked.extraRechecks ?? 0) + 1
      }
    }
  } else if (opt === 'allow-more') {
    stageState.extraRelaunches += 1
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else if (opt === 'relax') {
    stageState.castOverrides.push({ selector: { kind: 'relax' }, decisionId: dec.decisionId })
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else if (opt === 'prompt-only') {
    stageState.allowPromptOnly = true
    stageState.status = stage.rounds ? 'in-round' : 'open'
  } else {
    stageState.status = stage.rounds ? 'in-round' : 'open'
    const next =
      run.definition.stages[run.definition.stages.findIndex(({ id }) => id === stage.id) + 1]
    if (run.oneOff && next) {
      // locked when this stage's check passed, before the owner sent it back.
      run.stages[next.id]!.lockedTest = null
    }
  }
  return { code: 'applied', advancesFrom }
}

export function applySettledDecisionToRun(
  run: PipelineRunRecord,
  stage: PipelineStage,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>,
  nowIso: string,
  answered: AnsweredInputs = { members: [], reads: new Map() },
  skipResults?: SkipStageResults
): 'applied' | 'ignored' | 'input-changed' {
  const settled = settleDecision(run, stage, event, nowIso, answered)
  if (settled.advancesFrom !== null) {
    openNextEligibleStage(
      run,
      settled.advancesFrom,
      run.stages[stage.id]!.startingCommitByMember,
      skipResults,
      nowIso
    )
  }
  return settled.code
}

/**
 * Settles a decision and opens the next stage with automatic skips. The settlement is
 * worked out on a clone; the host facts are read against a fresh scope snapshot and the
 * run store is rechecked before anything is handed back, so a membership or revision
 * race falls back to opening without skips instead of skipping on stale facts.
 */
export async function applySettledDecisionToRunWithSkips(deps: {
  runs: PipelineRunStore
  scope: WorkstreamsScopePort
  gates?: GateExecutionPorts
  run: PipelineRunRecord
  stage: PipelineStage
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>
  nowIso: string
  answered?: AnsweredInputs
}): Promise<'applied' | 'ignored' | 'input-changed'> {
  const { run, stage, event, nowIso } = deps
  const answered = deps.answered ?? { members: [], reads: new Map() }
  const next =
    run.definition.stages[run.definition.stages.findIndex(({ id }) => id === stage.id) + 1]
  if (
    !deps.gates ||
    !next ||
    next.required ||
    next.skipConditions.length === 0 ||
    !['approve', 'accept', 'skip'].includes(event.optionId ?? '')
  ) {
    return applySettledDecisionToRun(run, stage, event, nowIso, answered)
  }
  const clone = structuredClone(run)
  const settled = settleDecision(clone, stage, event, nowIso, answered)
  if (settled.code !== 'applied' || settled.advancesFrom === null) {
    Object.assign(run, clone)
    return settled.code
  }
  const advancesFrom = settled.advancesFrom
  const openWithoutSkips = (target: PipelineRunRecord): void => {
    openNextEligibleStage(
      target,
      advancesFrom,
      target.stages[stage.id]!.startingCommitByMember,
      undefined,
      nowIso
    )
  }
  const fresh = await readFreshScopeSnapshot(deps.scope, run)
  const stored = deps.runs.getRun(run.projectKey, run.runId)
  if (!fresh || !stored || stored.revision !== run.revision) {
    Object.assign(run, clone)
    openWithoutSkips(run)
    return 'applied'
  }
  const collector = createSkipFactCollector({
    run: clone,
    members: fresh.members,
    gates: deps.gates,
    operationSalt: `${run.runId}:settled:${run.revision}:${event.decisionId}`
  })
  await openNextEligibleStageWithSkips(
    clone,
    advancesFrom,
    clone.stages[stage.id]!.startingCommitByMember,
    (nextStage) => collector.evaluateStage(nextStage),
    nowIso
  )
  const freshAfter = await readFreshScopeSnapshot(deps.scope, run)
  const storedAfter = deps.runs.getRun(run.projectKey, run.runId)
  if (!freshAfter || !storedAfter || storedAfter.revision !== run.revision) {
    const retry = structuredClone(run)
    settleDecision(retry, stage, event, nowIso, answered)
    Object.assign(run, retry)
    openWithoutSkips(run)
    return 'applied'
  }
  Object.assign(run, clone)
  return 'applied'
}
