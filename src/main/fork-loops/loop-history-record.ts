import { usesPool } from '../../shared/fork-loops/loop-agent-plan'
import { isPlainIdentifier, type LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { LoopDecisionRecord } from '../../shared/fork-loops/adaptive-decision-record'
import { isGoalVerified, type GoalEvidence } from '../../shared/fork-loops/adaptive-loop-view'
import { toMicros } from '../../shared/fork-loops/loop-budget-terms'
import { hasDoneSignal } from '../../shared/fork-loops/loop-decision'
import {
  checkpointStanding,
  decisionReason,
  ownerDecisionKind,
  ownerDecisionState,
  racePurpose,
  raceState,
  raceTrigger,
  restoreState,
  restoreTrigger,
  type LoopRecord
} from '../../shared/plugins/loop-history'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { operationDigest } from '../plugins/plugin-workflow-store'
import {
  assumedMicrosOf,
  attemptCost,
  raceSpending,
  type LoopAttemptCost
} from './loop-budget-accounting'
import { hasCarriedSpending } from './loop-budget-carry'
import { loopBudgetTotals, type LoopBudgetRead } from './loop-budget-state'
import { rubricAssessorBinary } from '../../shared/fork-loops/loop-judge-support'
import { needsEvaluator, needsRubricJudge } from './loop-config-support'
import type { StoredLoop } from './loop-database'
import { evaluatorCliForAgent } from './loop-evaluator'
import { RESTORE_OUTCOME } from './loop-owner-decision-store'

type Worker = { agent: string; model: string | null }

/** Codes stay plain text here: another build may have written them. */
export type LoopFacts = {
  attempts: { count: number; iterations: number; interrupted: number }
  iterations: { unpriced: number; evaluated: number; interrupted: number; first: number }
  recentIterations: GoalEvidence['recentIterations']
  /** The states its queue items are in, each once. */
  queue: NonNullable<GoalEvidence['queue']>
  checkpoints: {
    seq: number
    at: number
    objectiveRevision: number
    n: number | null
    attempt: number | null
    standing: string
    eligible: number
    withdrawn: number
  }[]
  restores: { seq: number; at: number; checkpoint: number; source: string; state: string }[]
  raceResults: { candidate_seq: number }[]
  races: {
    id: string
    at: number
    trigger: string
    purpose: string
    state: string
    workers: number
    appliedBy: string | null
  }[]
  /** The model as it was asked for, which can be any text. */
  workers: Worker[]
  /** Newest first, and none without an agent plan. */
  sessions: { n: number; attempt: number; session: number }[]
  questions: {
    id: string
    kind: string | null
    state: string
    askedAt: number
    answeredAt: number | null
    restoreState: string | null
  }[]
  grants: { by: string; count: number }[]
  choice?: { checkpoint: number; by: string }
  /** How each worker of a loop with a handoff policy started, newest first. */
  handoffs: { n: number; attempt: number; effective: string }[]
  totals: {
    decisions: number
    checkpoints: number
    restores: number
    ownerDecisions: number
    races: number
    steerNotes: number
  }
}

type Slot = { n: number; attempt: number }

type LoopHistorySource = {
  id: string
  revision: string
  loop: StoredLoop
  facts: LoopFacts
  /** Null for a loop that never had a budget. */
  ledger: LoopBudgetRead | null
  /** Oldest first, as the decisions are. */
  attempts: readonly LoopAttempt[]
  /** Newest first, also of attempts this build can't read. */
  slots: readonly (Slot & { disposition: string })[]
  decisions: readonly LoopDecisionRecord[]
}

type Cost = LoopRecord['total']['cost']

const UNKNOWN_COST: Cost = { micros: null, quality: 'unavailable' }
/** Where a person is certain to be the one asking; an agent can use the command line too. */
const PERSON_CLIENTS: readonly string[] = ['desktop', 'paired-device']

function sameSlot(left: Slot | null, right: Slot | null): boolean {
  return left?.n === right?.n && left?.attempt === right?.attempt
}

function objectiveOf({ config, objective }: StoredLoop): LoopRecord['objective'] {
  const { adaptive, done } = config
  if (!adaptive) {
    const signals = { command: done.check ? 1 : 0, evaluator: done.evaluator ? 1 : 0, rubric: 0 }
    return { class: 'standard', revision: null, signals }
  }
  const signals = { command: 0, evaluator: 0, rubric: 0 }
  if (adaptive.objective.kind === 'complete') {
    for (const { required, probe } of adaptive.objective.signals) {
      signals[probe.kind] += required ? 1 : 0
    }
  }
  return { class: adaptive.objective.kind, revision: objective?.revision ?? null, signals }
}

/** Agents that may take over, whether or not the loop has stalled yet. */
function poolOf({ agents }: StoredLoop['config']): Worker[] {
  return agents && usesPool(agents)
    ? agents.pool.map(({ agent, model = null }) => ({ agent, model }))
    : []
}

/**
 * Whether anyone but the loop's own agent and model worked on it, or may. The settings count too: only
 * loops that stall change their agent, so leaving out just those would flatter the setting.
 */
function hasOtherWorkers(
  { agent, launchOverrides, config }: StoredLoop,
  facts: LoopFacts
): boolean {
  const own = launchOverrides?.model ?? null
  return (
    poolOf(config).length > 0 ||
    [...(config.race?.approaches ?? []), ...facts.workers].some(
      (worker) => worker.agent !== agent || worker.model !== own
    )
  )
}

const plainModel = (model: string | null | undefined): string | null =>
  model && isPlainIdentifier(model) ? model : null

function rolesOf(loop: StoredLoop, facts: LoopFacts): LoopRecord['roles'] {
  const otherWorkers = hasOtherWorkers(loop, facts)
  // extra arguments can name another model
  const isKnown = !otherWorkers && !loop.launchOverrides?.agentArgs
  return {
    worker: { agent: loop.agent, model: isKnown ? plainModel(loop.launchOverrides?.model) : null },
    otherWorkers,
    judge: needsRubricJudge(loop.config)
      ? rubricAssessorBinary(loop.agent, loop.config.adaptive?.assessor)
      : needsEvaluator(loop.config)
        ? evaluatorCliForAgent(loop.agent)
        : null
  }
}

function policyOf({ config, preset, revisions }: StoredLoop): LoopRecord['policy'] {
  const { caps, budget, agents, race } = config
  const critic = agents?.critic
  const mayChange = agents && (agents.exploration !== 'keep-going' || agents.rotateEvery)
  const limits = {
    cost: caps.maxCostUsd,
    time: caps.maxActiveMinutes,
    iterations: caps.maxIterations,
    resets: budget?.maxResets,
    concurrency: budget?.maxConcurrency,
    // Evaluations 1.5.0 reads no field of these settings, and keeps their loops apart by these
    'agent-changes': mayChange ? agents.maxChanges : undefined,
    'critic-reviews': critic?.maxRounds,
    races: race?.maxRaces,
    'reset-approval': config.resetApproval
  }
  const names = [
    'cost',
    'time',
    'iterations',
    'resets',
    'concurrency',
    'agent-changes',
    'critic-reviews',
    'races',
    'reset-approval'
  ] as const
  return {
    preset,
    sessionPolicy: config.sessionPolicy,
    handoff: config.handoff?.policy ?? null,
    advice: config.referee?.mode ?? null,
    pacing: config.pacing.kind,
    asksBeforeNext: config.askBeforeNext,
    checkpointRecovery: config.checkpoints?.recovery ?? null,
    limits: names.filter((name) => limits[name] !== undefined),
    agents: agents
      ? {
          exploration: agents.exploration,
          takesTurns: agents.rotateEvery !== undefined,
          critic: critic ? { agent: critic.agent, model: plainModel(critic.model) } : null
        }
      : null,
    race: race
      ? { workers: race.approaches.length, waves: race.waves, onStall: race.onStall }
      : null,
    asksBeforeReset: config.resetApproval === 'ask',
    edited: revisions.config > 0
  }
}

function outcomeOf({ loop, facts, decisions }: LoopHistorySource): LoopRecord['outcome'] {
  if (loop.state !== 'completed') {
    return loop.state === 'stopped' ? 'stopped' : null
  }
  const { config, objective } = loop
  const decision = decisions.at(-1)
  const { recentIterations, queue } = facts
  const isVerified = config.adaptive
    ? isGoalVerified(
        {
          config,
          ...(objective ? { objective: { revision: objective.revision, decision } } : {}),
          recentIterations,
          queue
        },
        config.adaptive
      )
    : hasDoneSignal(config.done)
  return isVerified ? 'verified' : 'finished-unverified'
}

/** Takes out what the owner typed in, which nobody measured. */
function measuredCost(
  spentMicros: number | null,
  assumedMicros: number,
  quality: Cost['quality']
): Cost {
  const micros = Math.max(0, (spentMicros ?? 0) - assumedMicros)
  // nothing known of a partial cost is an unknown one, not a zero
  const isUnknown = quality === 'unavailable' || (quality === 'partial' && micros === 0)
  return spentMicros === null || isUnknown ? UNKNOWN_COST : { micros, quality }
}

/** What some of the loop's operations cost, apart from what its owner typed in for them. */
function costOf(
  ledger: LoopBudgetRead | null,
  { micros, quality, operationIds }: LoopAttemptCost
): Cost {
  return measuredCost(micros, ledger ? assumedMicrosOf(ledger.state, operationIds) : 0, quality)
}

function missingIterations({ loop, facts }: LoopHistorySource): number {
  return Math.max(0, loop.iterationsCompleted - facts.attempts.iterations)
}

function totalOf(source: LoopHistorySource): LoopRecord['total'] {
  const { loop, facts, ledger } = source
  const totals = ledger && loopBudgetTotals(ledger.state)
  const assumedMicros = totals?.assumedMicros ?? 0
  // without the first iteration, older ones were pruned and may have lacked anything
  const { unpriced, evaluated, interrupted, first } = facts.iterations
  const lostTime = interrupted > 0 || (first === 0 && loop.iterationsCompleted > 0)
  if (loop.config.adaptive && ledger && totals) {
    const { spentMicros, quality, activeMs } = totals
    // a Standard loop kept no waiting time, no cost of its evaluator and no time of a lost turn
    const isCarried = hasCarriedSpending(ledger.state, loop.id)
    const lacksCost = isCarried && (evaluated > 0 || first === 0)
    return {
      // `none` is a true zero: nothing that costs money was sent
      cost:
        quality === 'none'
          ? { micros: 0, quality: 'reported' }
          : measuredCost(
              spentMicros,
              assumedMicros,
              lacksCost && quality !== 'unavailable' ? 'partial' : quality
            ),
      assumedMicros,
      activeMs:
        activeMs.remainingIsUpperBound || (isCarried && lostTime) ? null : (activeMs.spent ?? 0),
      waitingMs:
        isCarried || facts.attempts.interrupted > 0 ? null : Math.round(loop.externalWaitMs)
    }
  }
  const isPriced = first > 0 && unpriced === 0 && evaluated === 0 && ledger === null
  const spentMicros = loop.costUsd === null ? null : toMicros(loop.costUsd)
  return {
    cost: measuredCost(spentMicros, assumedMicros, isPriced ? 'estimated' : 'partial'),
    assumedMicros,
    activeMs: lostTime ? null : Math.round(loop.activeMs),
    waitingMs: null
  }
}

/**
 * Whether the attempt ran in another session than the one before. False without an agent plan, which
 * records them, and null when one of the two is no longer kept.
 */
function isNewSession({ sessions }: LoopFacts, own: Slot, previous: Slot | null): boolean | null {
  if (!previous || sessions.length === 0) {
    return false
  }
  const sessionOf = (slot: Slot) => sessions.find((entry) => sameSlot(entry, slot))?.session
  const [now, before] = [sessionOf(own), sessionOf(previous)]
  return now === undefined || before === undefined ? null : now !== before
}

/**
 * What the loop asked for when the attempt began. A decision is filed only when it says something
 * new, so one that doesn't follow the attempt just before may be older than an edit.
 */
function sessionPolicyOf(
  { loop, facts, slots, decisions }: LoopHistorySource,
  { n, attempt, time }: LoopAttempt
): LoopRecord['policy']['sessionPolicy'] | null {
  if (loop.config.handoff || facts.handoffs.length > 0) {
    const handoff = facts.handoffs.find((entry) => sameSlot(entry, { n, attempt }))
    return handoff ? (handoff.effective === 'continue' ? 'continue' : 'fresh') : null
  }
  const own = slots.findIndex((slot) => sameSlot(slot, { n, attempt }))
  const previous = slots[own + 1] ?? null
  const isNew = isNewSession(facts, { n, attempt }, previous)
  if (isNew !== false) {
    return isNew ? 'fresh' : null
  }
  const decision = decisions.findLast(
    ({ at, explanation, basis }) =>
      explanation.outcome === 'iterating' &&
      at <= time.startedAt &&
      sameSlot(basis.iterationsThrough, previous)
  )
  if (decision) {
    const { explanation, basis } = decision
    return explanation.reason === 'retry-crashed' ? 'fresh' : basis.loop.sessionPolicy
  }
  return loop.revisions.config === 0 && previous?.disposition !== 'crashed'
    ? loop.config.sessionPolicy
    : null
}

function attemptOf(
  source: LoopHistorySource,
  attempt: LoopAttempt
): LoopRecord['attempts'][number] {
  const { n, attempt: retry, scope, input, disposition, verified, time, dropped } = attempt
  const paid = source.ledger && attemptCost(source.ledger, attempt)
  const cost = paid && paid.operationIds.length > 0 ? paid : attempt.cost
  const isTimeUnknown = time.activeMsUnknown === true
  const having = (outcome: string): number =>
    verified.observations.filter((observation) => observation.outcome === outcome).length
  return {
    n,
    attempt: retry,
    objectiveRevision: /^\d{1,9}$/.test(scope.objectiveRevision)
      ? Number(scope.objectiveRevision)
      : null,
    sessionPolicy: sessionPolicyOf(source, attempt),
    restored:
      input.restored &&
      !source.facts.raceResults.some(
        ({ candidate_seq: seq }) => input.parentCheckpoint === `checkpoint:${seq}`
      ),
    steered: input.steered,
    disposition,
    startedAt: time.startedAt,
    endedAt: time.endedAt,
    activeMs: isTimeUnknown ? null : time.activeMs,
    waitingMs: isTimeUnknown || disposition === 'interrupted' ? null : time.externalWaitMs,
    cost: costOf(source.ledger, cost),
    changedPaths: verified.changedPaths,
    checks: {
      passed: having('passed'),
      failed: having('failed'),
      unknown: having('unknown'),
      dropped: dropped.observations
    }
  }
}

function decisionOf({
  seq,
  at,
  explanation,
  basis
}: LoopDecisionRecord): LoopRecord['decisions'][number] {
  const { outcome, reason, progress, unmet } = explanation
  const failed = unmet.filter(({ status }) => status === 'failed').length
  return {
    seq,
    at,
    attempt: basis.iterationsThrough,
    outcome,
    reason: decisionReason.safeParse(reason).data ?? null,
    progress,
    unmet: { failed, unmeasured: unmet.length - failed }
  }
}

function questionOf(
  loopKey: string,
  { id, kind, state, askedAt, answeredAt, restoreState: ended }: LoopFacts['questions'][number]
): LoopRecord['ownerDecisions'][number] {
  const restore = restoreState.safeParse(ended).data
  const known = state === 'unknown' && restore ? RESTORE_OUTCOME[restore] : state
  return {
    id: operationDigest([loopKey, id]),
    kind: ownerDecisionKind.safeParse(kind).data ?? null,
    state: ownerDecisionState.safeParse(known).data ?? null,
    askedAt,
    waitedMs: answeredAt === null || answeredAt < askedAt ? null : answeredAt - askedAt
  }
}

function raceOf(
  { loop, ledger }: LoopHistorySource,
  { id, at, trigger, purpose, state, workers, appliedBy }: LoopFacts['races'][number]
): LoopRecord['races'][number] {
  const spent = ledger && raceSpending(ledger.state, { loopId: loop.id, id })
  return {
    at,
    trigger: raceTrigger.safeParse(trigger).data ?? null,
    purpose: racePurpose.safeParse(purpose).data ?? null,
    state: raceState.safeParse(state).data ?? null,
    workers,
    appliedBy: restoreTrigger.safeParse(appliedBy).data ?? null,
    cost: spent ? costOf(ledger, spent) : UNKNOWN_COST,
    activeMs: spent?.activeMs ?? null
  }
}

function limitsLoosened({ grants }: LoopFacts): { personClient: number; other: number } {
  const byPerson = grants.filter(({ by }) => PERSON_CLIENTS.includes(by))
  const sum = (of: LoopFacts['grants']): number => of.reduce((total, { count }) => total + count, 0)
  return { personClient: sum(byPerson), other: sum(grants) - sum(byPerson) }
}

function resultChosen({ choice }: LoopFacts): LoopRecord['interventions']['resultChosen'] {
  return choice
    ? { checkpoint: choice.checkpoint, personClient: PERSON_CLIENTS.includes(choice.by) }
    : null
}

/** Builds the published record. It copies numbers, known codes and digests, and no other text. */
export function loopRecordOf(source: LoopHistorySource): LoopRecord {
  const { id, revision, loop, facts, attempts, decisions } = source
  const { totals } = facts
  const isFolder =
    loop.workspaceKind === 'folder' || parseWorkspaceKey(loop.worktreeId)?.type === 'folder'
  return {
    version: 1,
    id,
    revision,
    purpose: 'live',
    workspace: isFolder ? 'folder' : 'git',
    state: loop.state === 'completed' || loop.state === 'stopped' ? 'ended' : 'open',
    pauseReason: loop.pauseReason,
    outcome: outcomeOf(source),
    startedAt: loop.createdAt,
    endedAt: loop.endedAt,
    iterations: loop.iterationsCompleted,
    objective: objectiveOf(loop),
    policy: policyOf(loop),
    roles: rolesOf(loop, facts),
    total: totalOf(source),
    interventions: {
      steerNotes: totals.steerNotes,
      limitsLoosened: loop.config.adaptive ? limitsLoosened(facts) : null,
      resultChosen: resultChosen(facts)
    },
    attempts: attempts.map((attempt) => attemptOf(source, attempt)),
    decisions: decisions.map(decisionOf),
    checkpoints: facts.checkpoints
      .map(({ seq, at, objectiveRevision, n, attempt, standing, eligible, withdrawn }) => ({
        seq,
        at,
        attempt: n === null || attempt === null ? null : { n, attempt },
        objectiveRevision,
        standing: checkpointStanding.safeParse(standing).data ?? 'unknown',
        eligible: eligible === 1,
        withdrawn: withdrawn === 1
      }))
      .toReversed(),
    restores: facts.restores
      .map(({ seq, at, checkpoint, source: trigger, state }) => ({
        seq,
        at,
        checkpoint,
        trigger: restoreTrigger.safeParse(trigger).data ?? null,
        state: restoreState.safeParse(state).data ?? null
      }))
      .toReversed(),
    ownerDecisions: facts.questions.map((question) => questionOf(id, question)).toReversed(),
    races: facts.races.map((race) => raceOf(source, race)).toReversed(),
    omitted: {
      attempts: facts.attempts.count - attempts.length,
      decisions: totals.decisions - decisions.length,
      checkpoints: totals.checkpoints - facts.checkpoints.length,
      restores: totals.restores - facts.restores.length,
      ownerDecisions: totals.ownerDecisions - facts.questions.length,
      races: totals.races - facts.races.length,
      iterations: missingIterations(source)
    }
  }
}
