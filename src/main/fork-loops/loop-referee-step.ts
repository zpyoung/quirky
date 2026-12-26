import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import type { LoopAgentGate } from '../../shared/fork-loops/loop-agent-gate'
import type { DecideNextInput, LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import { hasFullStallWindow } from '../../shared/fork-loops/loop-stall-window'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopStep } from './loop-between-iterations'
import type { StoredLoop } from './loop-database'
import type { LoopDecisionProposal } from './loop-owner-decisions'
import type { LoopReferee } from './loop-referee'

/** Takes a step in place of `due`, or answers null when the loop's settings allow none. */
export type StepInstead = (
  due: LoopAction,
  explained: ObjectiveExplanation,
  isCurrent: () => boolean
) => Promise<LoopStep | 'again' | 'overtaken' | null>

type RefereeStep =
  | LoopStep
  | 'again'
  | { kind: 'backtrack'; checkpoint: number; why: string }
  | null

type RefereedDecision = Omit<Parameters<LoopReferee['afterDecision']>[0], 'mayChangeCourse'> & {
  gate: LoopAgentGate | undefined
  acts: { onPlan: boolean; onRaces: boolean }
  instead: StepInstead
  file(explanation: ObjectiveExplanation): void
  propose(proposal: LoopDecisionProposal): void
  readHold(): DecideNextInput['hold']
  row(): StoredLoop
}

/** Whether the loop follows advice, and a person allowed steps that a change of course can lead to. */
function mayChangeCourse(
  { agents, race, referee }: LoopConfig,
  acts: RefereedDecision['acts']
): boolean {
  const planAllows = acts.onPlan && agents !== undefined && agents.exploration !== 'keep-going'
  return referee?.mode === 'act' && (planAllows || (acts.onRaces && race?.onStall === true))
}

/** Turns advice that a loop acts on into its next step. */
export class LoopRefereeStep {
  /** Advice to stop that nothing has answered yet; the referee gives it only once. */
  private adviceToStop: { detail: string; configRevision: number } | null = null

  constructor(private readonly referee: LoopReferee) {}

  begin(): void {
    this.referee.begin()
    this.forget()
  }

  /** The advice was about an agent, files or an attempt that no longer are the loop's last. */
  forget(): void {
    this.adviceToStop = null
  }

  agentReplaced(): void {
    this.referee.agentReplaced()
    this.forget()
  }

  /** Null leaves the decision as it is. */
  async afterDecision(decided: RefereedDecision): Promise<RefereeStep> {
    const { loop, action, explanation, gate, acts, instead, file, propose, readHold, row } = decided
    const { adviceToStop } = this
    const isWindowFull = hasFullStallWindow(gate?.settledInWindow)
    const advised =
      adviceToStop?.configRevision === loop.revisions.config && action.kind === 'start-iteration'
        ? { kind: 'escalate' as const, detail: adviceToStop.detail }
        : await this.referee.afterDecision({
            ...decided,
            mayChangeCourse: isWindowFull && mayChangeCourse(loop.config, acts)
          })
    if (advised.kind === 'wait') {
      return { kind: 'wait', until: advised.until, reason: 'pacing' }
    }
    if (advised.kind === 'backtrack') {
      return advised
    }
    if (advised.kind === 'ask') {
      const { proposal, reason, detail } = advised.question
      file({ ...explanation, outcome: 'paused', reason, detail })
      propose(proposal)
      return advised.question
    }
    // a step of the plan answers the advice until it had its time to show something
    if (advised.kind !== 'escalate' || !isWindowFull) {
      return null
    }
    const { detail } = advised
    const reason = 'no-progress'
    const stalled: ObjectiveExplanation = {
      ...explanation,
      outcome: 'best-effort',
      reason,
      detail
    }
    const { userPaused, stopRequested } = decided.input.hold
    const { updatedAt } = row()
    // someone typing changes nothing about the advice, which the referee would not repeat
    const step = await instead({ kind: 'pause', reason, detail }, stalled, () => {
      const hold = readHold()
      return (
        hold.userPaused === userPaused &&
        hold.stopRequested === stopRequested &&
        row().updatedAt === updatedAt
      )
    })
    const isDeciding = step === 'again' || step === 'overtaken'
    // a step that is still to be taken may fail, and one that was overtaken answers nothing
    const mayBeNeeded =
      step === 'overtaken' ||
      (!isDeciding && (step?.kind === 'change-worker' || step?.kind === 'race'))
    this.adviceToStop = mayBeNeeded ? { detail, configRevision: loop.revisions.config } : null
    if (!isDeciding && step && 'proposal' in step) {
      this.referee.holdForApproval()
    }
    if (step) {
      return isDeciding ? 'again' : step
    }
    file(stalled)
    return { kind: 'pause', reason, detail }
  }
}
