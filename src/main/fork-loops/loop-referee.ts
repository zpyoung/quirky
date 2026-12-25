import type { HandoffChoice } from '../../packages/plugin-sdk/handoff'
import {
  decideReferee,
  REFEREE_ATTEMPT_LIMIT,
  settleRefereeOutcome,
  type RefereeAction,
  type RefereeHold,
  type RefereeRecord
} from '../../packages/plugin-sdk/referee'
import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import { attemptName, type LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { DecideNextInput, LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import { loopRefereePolicy } from '../../shared/fork-loops/loop-referee'
import { UNMETERED_CALLS } from './loop-call-meter'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps, LoopRefereeSources } from './loop-driver-types'
import { loopProgressInput } from './loop-progress-input'
import { consultLoopReferee } from './loop-referee-call'
import type { LoopRefereeAdvice, LoopRefereeRecords } from './loop-referee-records'
import type { ResetQuestion } from './loop-reset-approval'
import type { LoopStore } from './loop-store'

/** Every attempt an input can hold, advised about once more after a wait. */
const ADVICE_CONSIDERED = 2 * REFEREE_ATTEMPT_LIMIT

export type RefereeOutcome =
  | { kind: 'proceed' }
  | { kind: 'overtaken' }
  | { kind: 'wait'; until: number }
  | { kind: 'escalate'; detail: string }
  /** A person has to agree to the fresh start first. */
  | { kind: 'ask'; question: ResetQuestion }
  | { kind: 'backtrack'; checkpoint: number; why: string }

/** Any of them only says that a change of course is due; the loop's settings say which. */
const COURSES = ['pivot', 'rotate', 'explore'] as const satisfies RefereeAction[]

const PROCEED: RefereeOutcome = { kind: 'proceed' }

/** Whether the next handoff makes the fresh start itself; otherwise only a step of the plan can. */
function handoffResets({ config }: StoredLoop): boolean {
  return config.handoff?.policy === 'adaptive'
}

/** What this loop can really do. The rest is reported as unsupported, never approximated. */
function supportedActions(
  loop: StoredLoop,
  deps: LoopDriverDeps,
  mayChangeCourse: boolean
): RefereeAction[] {
  const { config } = loop
  // a change of agent has already given the work after this attempt to a new session, and paid for it
  const isReplaced = deps.agents
    ?.changes(loop.id)
    .some(
      ({ state, step, afterN }) =>
        state === 'done' && step !== 'new-approach' && afterN >= loop.iterationsCompleted
    )
  return [
    'continue',
    'wait',
    'escalate',
    ...((handoffResets(loop) ? !isReplaced : mayChangeCourse) ? (['reset'] as const) : []),
    ...(mayChangeCourse ? COURSES : []),
    ...(deps.checkpoints && config.checkpoints?.recovery === 'automatic'
      ? (['backtrack'] as const)
      : [])
  ]
}

function describeAdvice({ recommendation }: RefereeRecord): string {
  const { reason = '', evidence = [] } = recommendation ?? {}
  return `progress advice: ${reason.replaceAll('_', ' ')} (iterations ${evidence.join(', ')})`
}

/**
 * Asks after an iteration whether its approach still pays off, once the objective, caps and holds
 * have all let the loop go on. Advice is filed before anything is done about it, once per attempt.
 */
export class LoopReferee {
  /** A waiting loop decides every second about the same evidence. */
  private lastJudged = ''
  private startedAt = 0

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps & { referee: LoopRefereeSources },
    private readonly now: () => number
  ) {}

  /** Call on start and resume: going on is then the user's decision, whatever was advised before. */
  begin(): void {
    this.startedAt = this.now()
  }

  /** What was advised is not done yet: a person has to agree to it first. */
  holdForApproval(): void {
    const advice = this.deps.referee.records.list(this.loopId, 1).at(-1)
    if (advice?.record.effective && advice.record.effective.action !== 'escalate') {
      this.deps.referee.records.update(this.loopId, advice.seq, {
        ...advice.record,
        veto: { reason: 'approval_missing', subject: null },
        effective: null
      })
    }
  }

  /** The agent that was replaced may be what the last advice waited for. */
  agentReplaced(): void {
    const advice = this.deps.referee.records.list(this.loopId, 1).at(-1)
    if (advice && this.deps.agents?.changes(this.loopId).at(-1)?.step === 'reset') {
      this.approved(advice)
    }
  }

  async afterDecision(args: {
    loop: StoredLoop
    input: DecideNextInput & Required<Pick<DecideNextInput, 'adaptive'>>
    action: LoopAction
    explanation: ObjectiveExplanation
    /** Whether the decision still stands: a stop, a pause or an edit may land while this asks. */
    stands(): boolean
    halt: AbortSignal
    /** Whether advice to change course can lead to a step that a person allowed. */
    mayChangeCourse: boolean
  }): Promise<RefereeOutcome> {
    const { loop, input, action, stands, mayChangeCourse } = args
    const { records, provider } = this.deps.referee
    const config = loop.config.referee
    const settled = input.history.findLast(({ endReason }) => endReason === 'settled')
    if (!config || !settled || action.kind === 'observe') {
      return PROCEED
    }
    const earlier = records.list(this.loopId, ADVICE_CONSIDERED)
    const pending = this.pendingWait(earlier.at(-1), attemptName(settled))
    if (action.kind === 'start-iteration' && pending !== null) {
      return { kind: 'wait', until: pending }
    }
    const held = earlier.at(-1)
    if (
      held?.record.veto?.reason === 'approval_missing' &&
      held.record.basis.attempt === attemptName(settled) &&
      action.kind === 'start-iteration' &&
      handoffResets(loop) &&
      this.deps.ledger?.resetsLeft(loop) !== 0
    ) {
      if (this.resetAnswer(loop) === 'approved') {
        this.approved(held)
        this.startsFresh(settled, held.record)
        return PROCEED
      }
      if (held.record.at > this.startedAt) {
        return this.askFirst(loop, describeAdvice(held.record))
      }
    }
    const judged = JSON.stringify([
      loop.objective?.revision,
      loop.restoreEpoch,
      attemptName(settled),
      action.kind
    ])
    if (judged === this.lastJudged) {
      return PROCEED
    }
    const progress = await loopProgressInput(args, earlier, this.deps)
    if (!progress) {
      return PROCEED
    }
    for (const { seq, record } of earlier.slice(-2)) {
      const next = settleRefereeOutcome(record, progress)
      // a hold or a pause can come before the last readings, which then follow it
      const mayBeRead =
        next.outcome?.progress === 'unknown' && (action.kind === 'wait' || action.kind === 'pause')
      if (next !== record && !mayBeRead) {
        records.update(this.loopId, seq, next)
      }
    }
    this.lastJudged = judged
    const asks = action.kind === 'start-iteration' || progress.waiting !== null
    const latest = earlier.at(-1)?.record
    const known =
      latest?.basis.attempt === progress.attempts.at(-1)?.attempt &&
      (latest?.recommendation?.action !== 'wait' || progress.waiting !== null)
    if (!asks || known || loop.iterationsCompleted % (config.every ?? 1) !== 0) {
      return PROCEED
    }
    const consultation = await consultLoopReferee({
      input: progress,
      provider,
      attempt: attemptName(settled),
      meter: this.deps.meterFor?.({ loopId: this.loopId, reason: 'advice' }) ?? UNMETERED_CALLS,
      halt: args.halt,
      now: this.now
    })
    const overtaken = !stands()
    const decide = (holds: RefereeHold[]): RefereeRecord =>
      decideReferee({
        consultation,
        input: progress,
        policy: loopRefereePolicy(config),
        host: {
          now: this.now(),
          owned: true,
          supported: supportedActions(loop, this.deps, mayChangeCourse),
          holds
        }
      })
    const advised = decide(overtaken ? ['decision_overtaken'] : [])
    const resetRefused =
      advised.effective?.action === 'reset' && this.deps.ledger?.resetsLeft(loop) === 0
    const asksFirst =
      !resetRefused &&
      advised.effective?.action === 'reset' &&
      handoffResets(loop) &&
      loop.config.resetApproval === 'ask'
    const record = resetRefused
      ? decide(['hard_cap'])
      : asksFirst
        ? decide(['approval_missing'])
        : advised
    records.add(this.loopId, settled, record)
    if (record.effective?.action === 'reset' && handoffResets(loop)) {
      this.startsFresh(settled, record)
    }
    this.deps.changed(this.loopId)
    if (resetRefused && action.kind === 'start-iteration') {
      // the rules only ask for help after a reset, which this loop can no longer make
      return { kind: 'escalate', detail: `${describeAdvice(record)}; no fresh starts are left` }
    }
    if (asksFirst && !overtaken && action.kind === 'start-iteration') {
      return this.askFirst(loop, describeAdvice(record))
    }
    return overtaken ? { kind: 'overtaken' } : outcomeOf(record, action, handoffResets(loop))
  }

  private resetAnswer(loop: StoredLoop): 'approved' | 'declined' | null {
    return loop.config.resetApproval === 'ask'
      ? (this.deps.agentServices?.standings.resetAnswer(loop) ?? null)
      : null
  }

  private askFirst(loop: StoredLoop, why: string): RefereeOutcome {
    const { standings } = this.deps.agentServices ?? {}
    return standings && this.resetAnswer(loop) !== 'declined'
      ? { kind: 'ask', question: standings.askForReset(loop, why) }
      : { kind: 'escalate', detail: `${why}; a fresh start needs your approval` }
  }

  private approved({ seq, record }: LoopRefereeAdvice): void {
    const { recommendation, veto } = record
    if (recommendation && veto?.reason === 'approval_missing') {
      const { action, checkpoint } = recommendation
      this.deps.referee.records.update(this.loopId, seq, {
        ...record,
        veto: null,
        effective: { action, checkpoint, wake: null }
      })
      this.deps.changed(this.loopId)
    }
  }

  /** Charges the fresh start that the next handoff makes. */
  private startsFresh({ n, attempt }: LoopAttempt, record: RefereeRecord): void {
    this.deps.ledger?.recordFreshStart(this.loopId, { n, attempt }, describeAdvice(record))
  }

  private pendingWait(latest: LoopRefereeAdvice | undefined, attempt: string): number | null {
    const { basis, effective, at } = latest?.record ?? {}
    const until = basis?.attempt === attempt && effective?.wake?.at
    return until && until > this.now() && (at ?? 0) >= this.startedAt ? until : null
  }
}

function outcomeOf(
  record: RefereeRecord,
  action: LoopAction,
  handoffTakesResets: boolean
): RefereeOutcome {
  const { effective } = record
  if (!effective || action.kind !== 'start-iteration') {
    return PROCEED
  }
  if (effective.action === 'wait' && effective.wake) {
    return { kind: 'wait', until: effective.wake.at }
  }
  const needsStep =
    COURSES.some((course) => course === effective.action) ||
    (effective.action === 'reset' && !handoffTakesResets)
  if (effective.action === 'escalate' || needsStep) {
    return { kind: 'escalate', detail: describeAdvice(record) }
  }
  return effective.action === 'backtrack' && effective.checkpoint !== null
    ? {
        kind: 'backtrack',
        checkpoint: Number(effective.checkpoint),
        why: describeAdvice(record)
      }
    : PROCEED
}

/**
 * The advice an adaptive handoff may follow for the session about to start: what was decided after
 * the last iteration, and only for the first attempt since then.
 */
export function refereeHandoffAdvice(
  store: Pick<LoopStore, 'getLoop' | 'listIterations'>,
  records: LoopRefereeRecords
): (loopId: string) => HandoffChoice | null {
  return (loopId) => {
    const loop = store.getLoop(loopId)
    const advice = records.list(loopId, 1).at(-1)
    const { recommendation, effective, basis } = advice?.record ?? {}
    if (
      !advice ||
      !recommendation ||
      !effective ||
      loop?.config.referee?.mode !== 'act' ||
      basis?.objective !== `objective:${loop.objective?.revision}`
    ) {
      return null
    }
    const rows = store.listIterations(loopId)
    const advised = rows.findIndex((row) => row.n === advice.n && row.attempt === advice.attempt)
    const [next, ...later] = rows.slice(advised + 1)
    // another queue item is other work, which the engine's own rule starts clean
    if (advised === -1 || later.length > 0 || next?.queueClaim !== rows[advised]?.queueClaim) {
      return null
    }
    const { reason } = recommendation
    if (effective.action === 'reset') {
      return { policy: 'evidence-only', reason }
    }
    return effective.action === 'continue' ? { policy: 'continue', reason } : null
  }
}
