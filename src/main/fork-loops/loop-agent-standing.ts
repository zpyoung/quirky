import {
  evidenceScopeOf,
  LOOP_EVIDENCE_SCOPE,
  queueClaimKey,
  settledIterationsOf,
  type FilesReplacedAt
} from '../../shared/fork-loops/adaptive-evidence-groups'
import type { LoopAgentGate } from '../../shared/fork-loops/loop-agent-gate'
import { MAIN_MEMBER_ID } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { LOOP_ATTEMPT_REPORT_LIMIT } from '../../shared/fork-loops/loop-attempt-report'
import { criticVerdict } from '../../shared/fork-loops/loop-critic-gate'
import {
  openFindingsOf,
  openFindingsText,
  type LoopFinding
} from '../../shared/fork-loops/loop-finding'
import { newApproachLines, standingApproaches } from '../../shared/fork-loops/loop-new-approach'
import { settledSince, stallWindowStart } from '../../shared/fork-loops/loop-stall-window'
import {
  startsFreshEachTime,
  type LoopStrategyInput
} from '../../shared/fork-loops/loop-strategy-decision'
import {
  countsAsChange,
  type LoopAgentChange,
  type LoopAgentChangeStore,
  type LoopChangeBasis
} from './loop-agent-change-store'
import type { LoopAttemptStore } from './loop-attempt-store'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCriticStore, StoredCriticReview } from './loop-critic-store'
import type { QueueItem, StoredIteration, StoredLoop } from './loop-database'
import {
  isResetApproved,
  resetQuestion,
  type ResetAnswer,
  type ResetQuestion,
  wasResetDeclined
} from './loop-reset-approval'
import type { LoopStore } from './loop-store'

type StandingSources = {
  loops: Pick<LoopStore, 'listIterations' | 'listQueue'>
  agents: Pick<LoopAgentChangeStore, 'changes' | 'sessions' | 'working'>
  reviews: Pick<LoopCriticStore, 'reviews' | 'findings'>
  attempts: Pick<LoopAttemptStore, 'list'>
  ledger?: Pick<LoopBudgetLedger, 'resetsLeft'>
  /** Newest first; absent on a host that can't ask. */
  resetAnswers?(loopId: string): ResetAnswer[]
}

/** Where a loop stands: what its agents tried since the last gain, and what they may still do. */
export type LoopAgentStanding = {
  /** Every change of the loop, oldest first. */
  changes: LoopAgentChange[]
  /** The attempts at the current work and goal, oldest first. */
  attempts: LoopAttempt[]
  lastGainN: number | null
  /** Settled iterations since the last gain or step. */
  settledWithoutGain: number
  settledSinceRotation: number
  strategy: Omit<LoopStrategyInput, 'plan' | 'trigger' | 'members'>
}

/** What a change of agent taken now would be decided about. */
export function changeBasisOf(loop: StoredLoop, queue: QueueItem[]): LoopChangeBasis {
  const item = queue.find(({ state }) => state === 'in-flight')
  return {
    scope: evidenceScopeOf(loop.config, queue),
    claim: item ? queueClaimKey(item) : null,
    objectiveRevision: loop.objective?.revision ?? 0,
    configRevision: loop.revisions.config,
    restoreEpoch: loop.restoreEpoch,
    afterN: loop.iterationsCompleted
  }
}

/** The iterations after which a review closed a finding. Nothing else shows that kind of gain. */
export function closingReviews<T extends { review: number; n: number }>(
  reviews: readonly T[],
  findings: readonly Pick<LoopFinding, 'closed'>[]
): T[] {
  const closing = new Set(
    findings.flatMap(({ closed }) => (closed && 'review' in closed.by ? [closed.by.review] : []))
  )
  return reviews.filter(({ review }) => closing.has(review))
}

/** Reads what the rules about a loop's agents need, always from what is stored. */
export class LoopAgentStandings {
  constructor(private readonly sources: StandingSources) {}

  basisOf(loop: StoredLoop): LoopChangeBasis {
    return changeBasisOf(loop, this.sources.loops.listQueue(loop.id))
  }

  of(loop: StoredLoop): LoopAgentStanding {
    const { loops, agents, ledger } = this.sources
    const { scope, objectiveRevision } = this.basisOf(loop)
    const changes = agents.changes(loop.id)
    const attempts = this.attemptsAt(loop.id, scope, objectiveRevision)
    const lastGainN = this.lastGain(loop.id, scope, objectiveRevision, attempts)
    const iterations = loops.listIterations(loop.id)
    const lastStepN = this.windowStart(loop.id, changes)
    const lastRotation = changes.findLast(
      ({ trigger, state }) =>
        trigger.kind === 'scheduled' && (state === 'done' || state === 'skipped')
    )
    const { maxIterations } = loop.config.caps
    const current = agents.working(loop.id)?.member ?? MAIN_MEMBER_ID
    const memberOf = new Map(agents.sessions(loop.id).map(({ seq, member }) => [seq, member]))
    return {
      changes,
      attempts,
      lastGainN,
      settledWithoutGain: settledSince(
        settledIterationsOf(iterations, scope),
        lastGainN === null || lastStepN === null
          ? (lastGainN ?? lastStepN)
          : Math.max(lastGainN, lastStepN)
      ),
      settledSinceRotation: settledSince(
        // work from before the plan was set is no turn of a rotation
        settledIterationsOf(iterations, LOOP_EVIDENCE_SCOPE).filter(
          ({ agentSession }) => agentSession !== null
        ),
        lastRotation?.afterN ?? null
      ),
      strategy: {
        startsFresh: startsFreshEachTime(loop.config),
        current,
        changesUsed: changes.filter(countsAsChange).length,
        tried: [
          ...(wasResetDeclined(this.askedResets(loop, scope), lastGainN)
            ? [{ step: 'reset' as const, from: current, to: current, failed: false }]
            : []),
          ...changes.flatMap((change) =>
            (change.state === 'done' || change.state === 'failed') &&
            change.trigger.kind !== 'settings' &&
            change.scope === scope &&
            change.objectiveRevision === objectiveRevision &&
            (lastGainN === null || lastGainN <= change.afterN)
              ? [
                  {
                    step: change.step,
                    from: memberOf.get(change.fromSession) ?? MAIN_MEMBER_ID,
                    to: change.toMember,
                    failed: change.state === 'failed'
                  }
                ]
              : []
          )
        ],
        iterationsLeft:
          maxIterations === undefined
            ? null
            : Math.max(0, maxIterations - loop.iterationsCompleted),
        resetsLeft: ledger?.resetsLeft(loop) ?? null
      }
    }
  }

  /** Where a person stands on ending the session that works now; null while nobody was asked. */
  resetAnswer(loop: StoredLoop): 'approved' | 'declined' | null {
    const { agents } = this.sources
    const working = agents.working(loop.id)
    if (isResetApproved(this.askedResets(loop, LOOP_EVIDENCE_SCOPE), working?.seq ?? null)) {
      return 'approved'
    }
    const { scope } = this.basisOf(loop)
    const { lastGainN } = this.of(loop)
    return wasResetDeclined(this.askedResets(loop, scope), lastGainN) ? 'declined' : null
  }

  /** Asks a person to end that session, for the reason `why`. */
  askForReset(loop: StoredLoop, why: string): ResetQuestion {
    const { ledger } = this.sources
    const last = this.settledIn(loop, LOOP_EVIDENCE_SCOPE).at(-1)
    return resetQuestion({
      loop,
      why,
      iteration: last ? { n: last.n, attempt: last.attempt } : null,
      resetsLeft: ledger?.resetsLeft(loop) ?? null
    })
  }

  /** What the plan adds to a decision; undefined without one. */
  gate(loop: StoredLoop, currentInput: string | null): LoopAgentGate | undefined {
    const { agents: plan } = loop.config
    if (!plan) {
      return undefined
    }
    const { loops, agents, reviews } = this.sources
    const { scope, objectiveRevision } = this.basisOf(loop)
    const start = this.windowStart(loop.id, agents.changes(loop.id))
    return {
      settledInWindow:
        start === null
          ? null
          : settledSince(settledIterationsOf(loops.listIterations(loop.id), scope), start),
      critic: plan.critic
        ? criticVerdict({
            reviews: reviews.reviews(loop.id),
            findings: reviews.findings(loop.id),
            scope,
            objectiveRevision,
            currentInput,
            reviewedThrough: loop.criticReviewedThrough,
            maxRounds: plan.critic.maxRounds
          })
        : null
    }
  }

  /** The iteration after which attempts count again as low value; null when nothing restarted it. */
  stallWindowStart(loop: StoredLoop): number | null {
    return loop.config.agents
      ? this.windowStart(loop.id, this.sources.agents.changes(loop.id))
      : null
  }

  /** The findings that still hold the current work back; without a critic none do. */
  openFindings(loop: StoredLoop): LoopFinding[] {
    return loop.config.agents?.critic
      ? openFindingsOf(this.sources.reviews.findings(loop.id), this.basisOf(loop))
      : []
  }

  /** What every prompt of a loop with a plan carries, whoever works. */
  promptLines(loop: StoredLoop): string[] {
    if (!loop.config.agents) {
      return []
    }
    const { scope, objectiveRevision } = this.basisOf(loop)
    const { changes, lastGainN } = this.of(loop)
    const approaches = standingApproaches(changes, { scope, objectiveRevision, lastGainN })
    const findings = openFindingsText(this.openFindings(loop))
    return [
      ...(findings === null ? [] : [findings]),
      ...(approaches === null ? [] : newApproachLines(approaches))
    ]
  }

  /** The iterations at the current work and goal whose own result closed a finding in a review. */
  closingIterations(loop: StoredLoop, replacedAt: FilesReplacedAt): ReadonlySet<number> {
    const { scope, objectiveRevision } = this.basisOf(loop)
    const own = this.closingAt(loop.id, scope, objectiveRevision).filter(
      (review) => review.at <= (replacedAt(review) ?? Infinity)
    )
    return new Set(own.map(({ n }) => n))
  }

  private settledIn(loop: StoredLoop, scope: string): StoredIteration[] {
    return settledIterationsOf(this.sources.loops.listIterations(loop.id), scope)
  }

  private askedResets(loop: StoredLoop, scope: string) {
    return {
      answers: loop.config.resetApproval ? (this.sources.resetAnswers?.(loop.id) ?? []) : [],
      objectiveRevision: loop.objective?.revision ?? 1,
      settled: this.settledIn(loop, scope)
    }
  }

  private windowStart(loopId: string, changes: readonly LoopAgentChange[]): number | null {
    const { reviews } = this.sources
    return stallWindowStart(
      changes.map(({ step, trigger, state, afterN }) => ({
        step,
        trigger: trigger.kind,
        isDone: state === 'done',
        afterN
      })),
      closingReviews(reviews.reviews(loopId), reviews.findings(loopId))
    )
  }

  private attemptsAt(loopId: string, scope: string, objectiveRevision: number): LoopAttempt[] {
    const item = scope === LOOP_EVIDENCE_SCOPE ? null : scope
    return this.sources.attempts
      .list(loopId, LOOP_ATTEMPT_REPORT_LIMIT)
      .attempts.filter(
        (attempt) =>
          attempt.scope.objectiveRevision === String(objectiveRevision) &&
          attempt.scope.queueItemId === item
      )
  }

  private lastGain(
    loopId: string,
    scope: string,
    objectiveRevision: number,
    attempts: readonly LoopAttempt[]
  ): number | null {
    const gains = [
      ...attempts.flatMap(({ disposition, n }) => (disposition === 'advanced' ? [n] : [])),
      ...this.closingAt(loopId, scope, objectiveRevision).map(({ n }) => n)
    ]
    return gains.length > 0 ? Math.max(...gains) : null
  }

  private closingAt(
    loopId: string,
    scope: string,
    objectiveRevision: number
  ): StoredCriticReview[] {
    const { reviews } = this.sources
    const findings = reviews
      .findings(loopId)
      .filter(
        (finding) => finding.scope === scope && finding.objectiveRevision === objectiveRevision
      )
    return closingReviews(reviews.reviews(loopId), findings)
  }
}
