import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import { OWN_AGENT_DID_NOT_START } from '../../shared/fork-loops/loop-agent-change-detail'
import { MAIN_MEMBER_ID, type LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import type { LoopAttemptSignal } from '../../shared/fork-loops/loop-attempt-signals'
import { LOW_VALUE_PAUSE } from '../../shared/fork-loops/loop-budget-allocation'
import { CRITIC_ROUNDS_USED } from '../../shared/fork-loops/loop-critic-hold'
import type { LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import { reportedApproaches } from '../../shared/fork-loops/loop-new-approach'
import {
  chooseLoopStrategy,
  type LoopStrategyInput,
  type LoopStrategyPauseDetail
} from '../../shared/fork-loops/loop-strategy-decision'
import { LOOP_NO_PROGRESS_ITERATIONS, type PauseReason } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import type { LoopAgentChangeRequest } from './loop-agent-change'
import type {
  LoopAgentChangeStore,
  LoopChangeTrigger,
  NewLoopAgentChange
} from './loop-agent-change-store'
import { sessionBindingOf, type LoopAgentSession } from './loop-agent-sessions'
import type { LoopAgentStanding, LoopAgentStandings } from './loop-agent-standing'
import type { StoredLoop } from './loop-database'
import type { ResetQuestion } from './loop-reset-approval'

/** What the plan makes of a decision. The caller files `explanation` over the decision's own. */
export type LoopAgentDirection =
  /** The decision stays as it is. */
  | { kind: 'proceed' }
  /** The loop goes on with a new approach. */
  | { kind: 'decide-again' }
  /** Something moved before anything was decided, so nothing has answered `action` yet. */
  | { kind: 'overtaken' }
  | {
      kind: 'pause'
      reason: PauseReason
      detail: PauseDetail
      explanation: ObjectiveExplanation | null
    }
  /** A person has to agree first. */
  | (ResetQuestion & { explanation: ObjectiveExplanation | null })
  /** Carry it out before anything is reserved, claimed or sent, then decide again. */
  | {
      kind: 'change-worker'
      request: LoopAgentChangeRequest
      explanation: ObjectiveExplanation | null
    }

type DirectorDeps = {
  agents: Pick<LoopAgentChangeStore, 'record' | 'working' | 'failedStarts'>
  standings: Pick<LoopAgentStandings, 'of' | 'basisOf' | 'resetAnswer' | 'askForReset'>
  /** Everyone who may work, with why one may not. Asked again before each change. */
  members(loop: StoredLoop, plan: LoopAgentPlan): Promise<LoopAgentMemberView[]>
  /** What the attempts show. It's filed with a change and causes none. */
  signals(loop: StoredLoop): LoopAttemptSignal[]
}

type PauseDetail = LoopStrategyPauseDetail | typeof OWN_AGENT_DID_NOT_START

type StallTrigger = 'stalled' | 'low-value'

const PROCEED = { kind: 'proceed' } as const
const DECIDE_AGAIN = { kind: 'decide-again' } as const

/** The critic's own pause has the same reason, but no step here could answer its findings. */
export function stallOf(action: LoopAction): StallTrigger | null {
  if (
    action.kind !== 'pause' ||
    action.reason !== LOW_VALUE_PAUSE.reason ||
    action.detail === CRITIC_ROUNDS_USED
  ) {
    return null
  }
  return action.detail === LOW_VALUE_PAUSE.detail ? 'low-value' : 'stalled'
}

/** Whether work is about to start that no worker holds yet, so a rotation takes nothing away. */
function startsNewWork(action: LoopAction): boolean {
  return (
    action.kind === 'start-iteration' || (action.kind === 'observe' && action.claim !== undefined)
  )
}

function startsNextTurn({ kind }: LoopAction): boolean {
  return kind === 'start-iteration' || kind === 'retry-crashed'
}

/** The limit is about the agent that works now, so it holds nobody who takes over. */
function isHeldByUsageLimit(action: LoopAction): boolean {
  return (
    (action.kind === 'wait' && action.reason === 'limit-reset') ||
    (action.kind === 'pause' && action.reason === 'usage-limit')
  )
}

/** The attempts a step rests on. */
function evidenceOf({ attempts }: LoopAgentStanding): LoopChangeTrigger['attempts'] {
  return attempts.slice(-LOOP_NO_PROGRESS_ITERATIONS).map(({ n, attempt }) => ({ n, attempt }))
}

function isStillAllowed(plan: LoopAgentPlan | undefined, session: LoopAgentSession): boolean {
  const { agent, model, effort, permission } = session.binding
  const member = plan?.pool.find(({ id }) => id === session.member)
  return (
    member !== undefined &&
    member.agent === agent &&
    (member.model ?? null) === model &&
    (member.effort ?? null) === effort &&
    (member.permissionMode === undefined || member.permissionMode === permission)
  )
}

type Direct = {
  loop: StoredLoop
  /** Null for a loop without a goal. */
  explanation: ObjectiveExplanation | null
}

/**
 * Turns a decision to pause for lack of progress into the simplest step the loop's agent plan still
 * allows, takes the turns of a fixed rotation, and moves the work off an agent the settings no
 * longer allow. It starts and stops nothing itself.
 */
export class LoopAgentDirector {
  constructor(private readonly deps: DirectorDeps) {}

  /** Call it after every decision, also for a loop without checkpoints or whose plan is gone. */
  async afterDecision({
    action,
    stands,
    ...decided
  }: Direct & {
    action: LoopAction
    /** Whether the loop is still what the decision was about. */
    stands(): boolean
  }): Promise<LoopAgentDirection> {
    const { loop } = decided
    if (startsNextTurn(action) || isHeldByUsageLimit(action)) {
      const working = this.deps.agents.working(loop.id)
      if (
        working &&
        working.member !== MAIN_MEMBER_ID &&
        !isStillAllowed(loop.config.agents, working)
      ) {
        return this.returnToMain(decided)
      }
    }
    const { agents: plan } = loop.config
    const trigger = plan && this.triggerOf(loop, plan, action)
    if (!plan || !trigger) {
      return PROCEED
    }
    const { standing } = trigger
    const input = { ...standing.strategy, plan, trigger: trigger.trigger }
    // the host is only asked who may work once that can matter
    if (chooseLoopStrategy({ ...input, members: [] }).kind === 'keep') {
      return PROCEED
    }
    const members = await this.deps.members(loop, plan)
    if (!stands()) {
      return { kind: 'overtaken' }
    }
    const decision = chooseLoopStrategy({ ...input, members })
    const filed: LoopChangeTrigger = {
      kind: input.trigger.kind,
      attempts: evidenceOf(standing),
      signals: this.deps.signals(loop)
    }
    if (trigger.isConsent && !(decision.kind === 'change' && decision.step === 'reset')) {
      return PROCEED
    }
    switch (decision.kind) {
      case 'keep':
        return PROCEED
      case 'pause':
        if (filed.kind === 'scheduled') {
          this.record(
            loop,
            { step: 'rotate', toMember: standing.strategy.current },
            filed,
            decision.skipped
          )
        }
        return this.pause(
          decided,
          // the loop isn't stalled when only a turn of its rotation can't be taken
          filed.kind === 'scheduled' ? 'ask-before-next' : 'no-progress',
          decision.detail
        )
      case 'change': {
        const { step, to, skipped } = decision
        if (step === 'new-approach') {
          const { attempts, lastGainN } = standing
          const approaches = reportedApproaches(
            attempts.filter(({ n }) => lastGainN === null || n > lastGainN)
          )
          this.record(loop, { step, toMember: to }, { ...filed, approaches }, skipped)
          return DECIDE_AGAIN
        }
        const mustAsk = step === 'reset' && loop.config.resetApproval === 'ask'
        if (mustAsk && this.deps.standings.resetAnswer(loop) !== 'approved') {
          return this.askForReset(decided, action)
        }
        return this.changeTo(decided, {
          step,
          to: {
            member: to,
            binding: plan.pool.find(({ id }) => id === to) ?? null,
            permission: members.find(({ id }) => id === to)?.permission ?? null
          },
          trigger: filed,
          skipped
        })
      }
    }
  }

  private triggerOf(
    loop: StoredLoop,
    plan: LoopAgentPlan,
    action: LoopAction
  ): {
    trigger: LoopStrategyInput['trigger']
    standing: LoopAgentStanding
    /** Whether only a person's answer calls for a step, and no other than a fresh session. */
    isConsent?: true
  } | null {
    const { standings } = this.deps
    const stall = stallOf(action)
    if (stall) {
      return plan.exploration === 'keep-going'
        ? null
        : { trigger: { kind: stall }, standing: standings.of(loop) }
    }
    // resuming lets the loop work on, but the person resumed it for the session they agreed to
    if (
      action.kind === 'start-iteration' &&
      loop.config.resetApproval === 'ask' &&
      standings.resetAnswer(loop) === 'approved'
    ) {
      return { trigger: { kind: 'stalled' }, standing: standings.of(loop), isConsent: true }
    }
    if (
      plan.rotateEvery === undefined ||
      !startsNewWork(action) ||
      standings.basisOf(loop).claim !== null
    ) {
      return null
    }
    const standing = standings.of(loop)
    const { settledSinceRotation } = standing
    return { trigger: { kind: 'scheduled', settledSinceRotation }, standing }
  }

  private askForReset({ loop, explanation }: Direct, action: LoopAction): LoopAgentDirection {
    const detail = action.kind === 'pause' && action.detail
    const why = detail && detail !== LOW_VALUE_PAUSE.detail ? `: ${detail}` : ''
    return {
      ...this.deps.standings.askForReset(
        loop,
        `Nothing got better in the last ${LOOP_NO_PROGRESS_ITERATIONS} iterations${why}`
      ),
      explanation: explanation && {
        ...explanation,
        outcome: 'paused',
        reason: 'ask-before-next'
      }
    }
  }

  /** A person asked for this by editing, so it uses up none of the changes they allowed. */
  private returnToMain(decided: Direct): LoopAgentDirection {
    const { loop } = decided
    const main = sessionBindingOf(loop, MAIN_MEMBER_ID, null)
    const hasFailed = this.deps.agents
      .failedStarts(loop.id)
      .some((binding) => structuralValuesEqual(binding, main))
    return hasFailed
      ? this.pause(decided, 'ask-before-next', OWN_AGENT_DID_NOT_START)
      : this.changeTo(decided, {
          step: 'rotate',
          to: { member: MAIN_MEMBER_ID, binding: null, permission: null },
          trigger: { kind: 'settings', attempts: [], signals: [] },
          skipped: []
        })
  }

  private record(
    loop: StoredLoop,
    change: Pick<NewLoopAgentChange, 'step' | 'toMember'>,
    trigger: LoopChangeTrigger,
    skipped: NewLoopAgentChange['skipped']
  ): void {
    const { agents, standings } = this.deps
    agents.record(
      loop.id,
      { ...standings.basisOf(loop), ...change, trigger, skipped },
      change.step === 'new-approach' ? 'done' : 'skipped'
    )
  }

  private pause(
    { explanation }: Direct,
    reason: PauseReason,
    detail: PauseDetail
  ): LoopAgentDirection {
    const outcome = reason === 'no-progress' ? 'best-effort' : 'paused'
    return {
      kind: 'pause',
      reason,
      detail,
      // people read the explanation as it is, and `detail` is a code that only the pause puts in words
      explanation: explanation && { ...explanation, outcome, reason }
    }
  }

  private changeTo({ explanation }: Direct, request: LoopAgentChangeRequest): LoopAgentDirection {
    return {
      kind: 'change-worker',
      request,
      explanation: explanation && { ...explanation, outcome: 'iterating', reason: 'agent-change' }
    }
  }
}
