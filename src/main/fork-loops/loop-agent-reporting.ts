import { LOOP_EVIDENCE_SCOPE } from '../../shared/fork-loops/adaptive-evidence-groups'
import { MAIN_MEMBER_ID, type LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentChangeView,
  LoopAgentMemberView,
  LoopAgentsReport,
  LoopAgentsSummary,
  LoopCriticReviewView,
  LoopNextStep
} from '../../shared/fork-loops/loop-agent-report'
import { LOOP_ATTEMPT_REPORT_LIMIT } from '../../shared/fork-loops/loop-attempt-report'
import { loopChangeOutcome } from '../../shared/fork-loops/loop-change-outcome'
import type { LoopFinding } from '../../shared/fork-loops/loop-finding'
import { describeNextStep } from '../../shared/fork-loops/loop-next-step'
import type { LoopAgentChange, LoopAgentChangeStore } from './loop-agent-change-store'
import { sessionBindingOf } from './loop-agent-sessions'
import {
  closingReviews,
  type LoopAgentStanding,
  type LoopAgentStandings
} from './loop-agent-standing'
import type { LoopAttemptStore } from './loop-attempt-store'
import type { LoopCriticStore, StoredCriticReview } from './loop-critic-store'
import { LoopStoreError, type StoredLoop } from './loop-database'
import { isEnded, type LoopStore } from './loop-store'

type ReportSources = {
  loops: Pick<LoopStore, 'listIterations'>
  attempts: Pick<LoopAttemptStore, 'list'>
  agents: Pick<LoopAgentChangeStore, 'sessions' | 'working' | 'changes' | 'open' | 'failedStarts'>
  reviews: Pick<LoopCriticStore, 'reviews' | 'findings'>
  standings: Pick<LoopAgentStandings, 'of' | 'openFindings'>
  members(loop: StoredLoop, plan: LoopAgentPlan): Promise<LoopAgentMemberView[]>
  /** Something a snapshot shows became known after it was made. */
  changed(loopId: string): void
}

type NamesOfMembers = (session: number | null) => string

function reviewView({
  review,
  n,
  attempt,
  result,
  reason,
  critic,
  unsupported,
  at
}: StoredCriticReview): LoopCriticReviewView {
  return { review, n, attempt, result, reason, critic, unsupported, at }
}

function waitingFor(
  { state }: LoopAgentChange,
  loop: StoredLoop
): NonNullable<LoopAgentsSummary['changing']>['waitingFor'] {
  if (state === 'releasing' || state === 'blocked') {
    return 'old-agent'
  }
  return loop.state === 'needs-you' ? 'person' : 'start'
}

function outcomeOf(
  { seq, scope, objectiveRevision, afterN }: LoopAgentChange,
  seen: {
    changes: readonly LoopAgentChange[]
    listed: ReturnType<LoopAttemptStore['list']>
    reviews: readonly StoredCriticReview[]
    findings: readonly LoopFinding[]
  }
): LoopAgentChangeView['outcome'] {
  const { attempts, omitted } = seen.listed
  const next = seen.changes.find((other) => other.seq > seq && other.state === 'done')
  const closing = new Set(
    closingReviews(
      seen.reviews,
      seen.findings.filter(
        (finding) => finding.scope === scope && finding.objectiveRevision === objectiveRevision
      )
    ).map(({ n }) => n)
  )
  const item = scope === LOOP_EVIDENCE_SCOPE ? null : scope
  const outcome = loopChangeOutcome(
    attempts
      .filter(
        (attempt) =>
          attempt.n > afterN &&
          (next === undefined || attempt.n <= next.afterN) &&
          attempt.scope.objectiveRevision === String(objectiveRevision) &&
          attempt.scope.queueItemId === item
      )
      .map(({ disposition, n }) => ({ disposition, closedFinding: closing.has(n) }))
  )
  const isCutOff = omitted > 0 && (attempts[0]?.n ?? Number.POSITIVE_INFINITY) > afterN + 1
  return isCutOff && outcome !== 'improved' ? 'not-measured' : outcome
}

/** What people see of a loop's agents: who works and why, who worked, and what may come next. */
export class LoopAgentReports {
  /** The host answers this too slowly for a snapshot, so the last answer is kept. */
  private readonly known = new Map<
    string,
    { about: string; iterations: number; members: LoopAgentMemberView[] }
  >()
  private readonly asking = new Set<string>()

  constructor(private readonly sources: ReportSources) {}

  /** For every snapshot; undefined without an agent plan. */
  summary(loop: StoredLoop): LoopAgentsSummary | undefined {
    const { agents: plan } = loop.config
    if (!plan) {
      return undefined
    }
    const { agents, standings } = this.sources
    const standing = standings.of(loop)
    const { strategy } = standing
    const memberOf = this.memberNames(loop.id)
    const working = agents.working(loop.id)
    const binding = working?.binding ?? sessionBindingOf(loop, MAIN_MEMBER_ID, null)
    const open = agents.open(loop.id)
    const last = standing.changes.findLast(({ state }) => state === 'done')
    return {
      level: plan.exploration,
      builder: {
        member: strategy.current,
        agent: binding.agent,
        model: binding.model,
        isMain: strategy.current === MAIN_MEMBER_ID,
        sinceIteration: this.sinceIteration(loop.id, strategy.current, memberOf)
      },
      changesUsed: strategy.changesUsed,
      maxChanges: plan.maxChanges,
      changing: open && {
        step: open.step,
        to: open.toMember,
        waitingFor: waitingFor(open, loop)
      },
      next: open || isEnded(loop.state) ? null : this.nextStep(loop, plan, standing),
      lastChange: last
        ? {
            step: last.step,
            from: memberOf(last.fromSession),
            to: last.toMember,
            trigger: last.trigger.kind,
            at: last.endedAt ?? last.at
          }
        : null,
      openFindings: standings.openFindings(loop).length
    }
  }

  /** Asks the host again who may work, because a person is looking at exactly that. */
  async report(loop: StoredLoop): Promise<LoopAgentsReport> {
    const { agents: plan } = loop.config
    if (!plan) {
      throw new LoopStoreError('loop_config_unsupported', 'This loop only uses its own agent')
    }
    const members = await this.ask(loop, plan)
    const summary = this.summary(loop)
    if (!summary) {
      throw new LoopStoreError('loop_changed', 'The loop changed while its agents were read')
    }
    const { agents, reviews } = this.sources
    return {
      plan,
      summary,
      members,
      sessions: agents
        .sessions(loop.id)
        .map(({ seq, member, binding, state, detail, startedAt, endedAt }) => ({
          seq,
          member,
          agent: binding.agent,
          model: binding.model,
          effort: binding.effort,
          permission: binding.permission,
          state,
          detail,
          startedAt,
          endedAt
        })),
      changes: this.changeViews(loop.id),
      reviews: reviews.reviews(loop.id).map(reviewView),
      findings: reviews.findings(loop.id)
    }
  }

  private memberNames(loopId: string): NamesOfMembers {
    const names = new Map(
      this.sources.agents.sessions(loopId).map(({ seq, member }) => [seq, member])
    )
    // work from before sessions were kept was done by the loop's own agent
    return (session) => (session === null ? undefined : names.get(session)) ?? MAIN_MEMBER_ID
  }

  /** Where the unbroken run of iterations by whoever works now began. */
  private sinceIteration(loopId: string, member: string, memberOf: NamesOfMembers): number | null {
    let since: number | null = null
    for (const { n, agentSession } of this.sources.loops.listIterations(loopId).toReversed()) {
      if (memberOf(agentSession) !== member) {
        break
      }
      since = n
    }
    return since
  }

  /** Null as well while the host hasn't said who may work and that would make a difference. */
  private nextStep(
    loop: StoredLoop,
    plan: LoopAgentPlan,
    { settledWithoutGain, settledSinceRotation, strategy }: LoopAgentStanding
  ): LoopNextStep | null {
    const nextWith = (members: Pick<LoopAgentMemberView, 'id' | 'eligibility'>[]) =>
      describeNextStep({ ...strategy, plan, members, settledWithoutGain, settledSinceRotation })
    const known = this.known.get(loop.id)
    const isKnown = known?.about === this.aboutMembers(loop)
    if (isKnown && known.iterations === loop.iterationsCompleted) {
      return nextWith(known.members)
    }
    const next = nextWith([])
    const others = [MAIN_MEMBER_ID, ...plan.pool.map(({ id }) => id)]
    const ifAllMay = nextWith(
      others.map((id) => ({ id, eligibility: { eligible: true, notes: [] } }))
    )
    if (next?.kind === ifAllMay?.kind) {
      return next
    }
    // usage limits end and agents get installed while a loop runs, so an answer lasts one iteration
    this.askLater(loop, plan)
    return isKnown ? nextWith(known.members) : null
  }

  private aboutMembers(loop: StoredLoop): string {
    return `${loop.revisions.config}:${this.sources.agents.failedStarts(loop.id).length}`
  }

  private async ask(loop: StoredLoop, plan: LoopAgentPlan): Promise<LoopAgentMemberView[]> {
    const about = this.aboutMembers(loop)
    const members = await this.sources.members(loop, plan)
    this.known.set(loop.id, { about, iterations: loop.iterationsCompleted, members })
    return members
  }

  private askLater(loop: StoredLoop, plan: LoopAgentPlan): void {
    const { id } = loop
    if (this.asking.has(id)) {
      return
    }
    this.asking.add(id)
    void this.ask(loop, plan)
      .then(() => this.sources.changed(id))
      .catch((error: unknown) => {
        console.warn(`[loops] could not tell which agents may work on loop ${id}:`, error)
      })
      .finally(() => this.asking.delete(id))
  }

  private changeViews(loopId: string): LoopAgentChangeView[] {
    const { agents, attempts, reviews } = this.sources
    const memberOf = this.memberNames(loopId)
    const changes = agents.changes(loopId)
    const seen = {
      changes,
      listed: attempts.list(loopId, LOOP_ATTEMPT_REPORT_LIMIT),
      reviews: reviews.reviews(loopId),
      findings: reviews.findings(loopId)
    }
    return changes.map((change) => {
      const { trigger, state } = change
      return {
        seq: change.seq,
        step: change.step,
        from: memberOf(change.fromSession),
        to: change.toMember,
        trigger: { kind: trigger.kind, attempts: trigger.attempts, signals: trigger.signals },
        skipped: change.skipped,
        state,
        detail: change.detail,
        outcome: state === 'done' ? outcomeOf(change, seen) : null,
        afterIteration: change.afterN,
        at: change.at,
        endedAt: change.endedAt
      }
    })
  }
}
