import { outcomeOf } from '../../shared/fork-loops/adaptive-decision'
import type { ObjectiveExplanation } from '../../shared/fork-loops/adaptive-observation'
import type { LoopAction } from '../../shared/fork-loops/loop-decision'
import type { IterationPhase, NeedsYouReason } from '../../shared/fork-loops/loop-types'
import type { LoopAgentChangeRequest } from './loop-agent-change'
import type { LoopAgentDirection, LoopAgentDirector } from './loop-agent-director'
import { LoopAgentHandover, type AgentHandoverOutcome } from './loop-agent-handover'
import type { LoopDriverPayment } from './loop-driver-payment'
import type { LoopDriverDeps } from './loop-driver-types'
import { LAUNCHED_SESSION, type LoopSessionUse } from './loop-iteration-handoff'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import type { LoopDecisionProposal } from './loop-owner-decisions'
import type { LoopRaceDirection, LoopRaceTurnEnd, LoopRaceTurns } from './loop-race-turn'
import type { ResetQuestion } from './loop-reset-approval'

type LoopRaceStep = Extract<LoopRaceDirection, { kind: 'race' }>

/** What a loop does next. Only the host takes the steps that `LoopAction` doesn't have. */
export type LoopStep =
  | LoopAction
  | Extract<LoopAgentDirection, { kind: 'change-worker' }>
  | LoopRaceStep
  | ResetQuestion

/** The step a loop's races take in place of a decision, or null when they leave it as it is. */
export async function racedStep(
  races: Pick<LoopRaceTurns, 'afterDecision'>,
  decided: Parameters<LoopRaceTurns['afterDecision']>[0],
  explanation: ObjectiveExplanation,
  file: (explanation: ObjectiveExplanation) => void
): Promise<LoopStep | null> {
  const direction = await races.afterDecision(decided)
  if (direction.kind === 'proceed') {
    return null
  }
  if (direction.kind === 'pause') {
    file({ ...explanation, outcome: 'paused', reason: direction.reason })
  }
  return direction
}

/**
 * The step an agent plan takes in place of a decision. The loop decides anew on `again`, after a step
 * that needs no other agent, and on `overtaken`, before any.
 */
export async function directedStep(
  director: Pick<LoopAgentDirector, 'afterDecision'>,
  decided: Parameters<LoopAgentDirector['afterDecision']>[0],
  file: (explanation: ObjectiveExplanation) => void,
  propose?: (proposal: LoopDecisionProposal) => void
): Promise<LoopStep | 'again' | 'overtaken' | null> {
  const direction = await director.afterDecision(decided)
  switch (direction.kind) {
    case 'proceed':
      return null
    case 'decide-again':
      return 'again'
    case 'overtaken':
      return 'overtaken'
    case 'pause': {
      const { explanation, ...paused } = direction
      if (explanation) {
        file(explanation)
      }
      if ('proposal' in paused) {
        propose?.(paused.proposal)
      }
      return paused
    }
    case 'change-worker':
      if (direction.explanation) {
        file(direction.explanation)
      }
      return direction
  }
}

/** What work between iterations needs from its driver. */
type BetweenIterationsHost = {
  now(): number
  disposed(): boolean
  /** A pause or a stop was asked for, or Quirky is closing. */
  isHalting(): boolean
  /** Whether the loop is to stop at once, whatever it is doing. */
  stopsNow(): boolean
  /** Aborts on a stop at once and on closing, but on no pause. */
  renewAbort(): AbortSignal
  /** Set while the loop's pane is being opened anew. */
  reopening(): Promise<void> | null
  payment: Pick<
    LoopDriverPayment,
    'waiting' | 'waited' | 'startupTimeMs' | 'agentReplaced' | 'raceEnded' | 'decided'
  >
  objective: Pick<LoopObjectiveRunner, 'agentReplaced' | 'filesReplaced'>
  session: LoopSessionUse
  accrue(): void
  showPhase(phase: IterationPhase): void
  startHold(): void
  endHold(): void
  enterNeedsYou(reason: NeedsYouReason): void
  leaveNeedsYou(phase: IterationPhase): void
  /** Changes only the state; whoever is needed was named in a notification of its own. */
  showNeedsYou(isNeeded: boolean): void
  notifyNeedsYou(detail: string): void
  /** Reads the usage limit in the driver's own evidence again, for the agent that works now. */
  rereadUsageLimit(): void
  /** Drops the driver's own evidence, which is about files that are gone. */
  forgetEvidence(): void
}

const GO_ON: AgentHandoverOutcome = { kind: 'go-on', isReplaced: false }

/** What a driver does while no iteration runs, besides waiting and measuring. */
export class LoopBetweenIterations {
  private readonly handover: LoopAgentHandover | null
  /** Aborts on every pause and stop, unlike an iteration's own signal. */
  private halt = new AbortController()
  private showsNeedsYou = false

  constructor(
    private readonly loopId: string,
    private readonly deps: LoopDriverDeps,
    private readonly host: BetweenIterationsHost
  ) {
    const { agentServices } = deps
    this.handover = agentServices
      ? new LoopAgentHandover(
          loopId,
          { ...deps, agentServices },
          {
            now: host.now,
            watch: () => ({
              onPhase: (phase) => host.showPhase(phase),
              onHoldStart: () => host.startHold(),
              onHoldEnd: () => host.endHold(),
              onBlocked: (reason) => {
                this.showsNeedsYou = true
                host.enterNeedsYou(reason)
              },
              onUnblocked: () => this.leaveNeedsYou(),
              timeoutMs: host.payment.startupTimeMs()
            }),
            control: () => ({ signal: this.halt.signal, isClosing: () => host.disposed() })
          }
        )
      : null
  }

  /** Call on every pause, stop and shutdown. */
  interrupt(): void {
    this.halt.abort()
  }

  /** For work that a pause or a stop calls off. */
  haltSignal(): AbortSignal {
    if (this.halt.signal.aborted && !this.host.isHalting()) {
      this.halt = new AbortController()
    }
    return this.halt.signal
  }

  /** Whether the loop's agent is being changed, so nobody may open its tab anew. */
  isChangingAgent(): boolean {
    return this.handover?.isRunning() ?? false
  }

  async idle(): Promise<void> {
    await this.handover?.idle()
  }

  /** Whether the last start or pause left a change that has to be settled before any decision. */
  hasOpenChange(): boolean {
    return this.handover !== null && this.deps.agentServices?.agents.open(this.loopId) !== null
  }

  settle(): Promise<AgentHandoverOutcome> {
    return this.handOver((handover) => handover.settle())
  }

  /** Carries out a `change-worker` step. */
  changeAgent(request: LoopAgentChangeRequest): Promise<AgentHandoverOutcome> {
    return this.handOver((handover) =>
      // the next decision reads the pause or the stop, so no agent is started for nothing
      this.host.isHalting() ? Promise.resolve(GO_ON) : handover.change(request)
    )
  }

  /** Drops an open change of a loop that is stopped, and keeps the old agent. */
  async abandonChange(): Promise<void> {
    await this.handover?.abandon()
  }

  /** Drives a race in place of an iteration. Null when the loop decides again. */
  async race(step: LoopRaceStep): Promise<Extract<LoopRaceTurnEnd, { kind: 'pause' }> | null> {
    const { host } = this
    const { raceTurns } = this.deps
    if (!raceTurns) {
      throw new Error('This host cannot race approaches for a loop.')
    }
    // the next decision reads the pause or the stop, and puts the race down
    if (host.isHalting()) {
      return null
    }
    host.accrue()
    const end = await raceTurns
      .take(step, {
        signal: host.renewAbort(),
        isPausing: () => host.isHalting() && !host.disposed(),
        onAsking: ({ asks, isHeldUp }) => {
          if (host.disposed()) {
            return
          }
          if (isHeldUp !== this.showsNeedsYou) {
            this.showsNeedsYou = isHeldUp
            host.showNeedsYou(isHeldUp)
          }
          if (asks !== null) {
            host.notifyNeedsYou(`worker ${asks} of its race is waiting for your answer`)
          }
        },
        isOver: () => host.stopsNow() && !host.disposed()
      })
      // its workers and checks pay for their own time
      .finally(() => host.accrue())
    if (this.showsNeedsYou && !host.disposed()) {
      this.showsNeedsYou = false
      host.showNeedsYou(false)
    }
    host.payment.raceEnded()
    if (end.kind === 'pause') {
      host.payment.decided(end)
      this.filePauseAfterRace(end)
      return end
    }
    if (end.hasNewFiles) {
      host.forgetEvidence()
      host.objective.filesReplaced()
      host.session.settledHere = null
    }
    return null
  }

  /** Files why the loop pauses after a race that took the place of its last decision. */
  private filePauseAfterRace(action: Extract<LoopAction, { kind: 'pause' }>): void {
    const { store } = this.deps
    const last = store.listDecisions(this.loopId, 1).at(-1)
    if (last) {
      const explanation = { ...last.explanation, ...outcomeOf(action) }
      store.recordDecision(this.loopId, { at: this.host.now(), explanation, basis: last.basis })
    }
  }

  /** A race that waits for its turn is over once the loop pauses; one that ran is left as it is. */
  putRaceDown(): void {
    try {
      this.deps.raceTurns?.loopPaused(this.loopId)
    } catch (error) {
      console.warn('[loops] could not put down a race:', error)
    }
  }

  private async handOver(
    work: (handover: LoopAgentHandover) => Promise<AgentHandoverOutcome>
  ): Promise<AgentHandoverOutcome> {
    const { handover, host } = this
    if (!handover) {
      throw new Error('This host cannot change the agent of a loop.')
    }
    // both would start an agent
    for (let pending = host.reopening(); pending; pending = host.reopening()) {
      await pending
    }
    if (host.disposed()) {
      return { kind: 'closing' }
    }
    this.haltSignal()
    host.accrue()
    // a person at the old agent is waited for, which costs the loop nothing
    host.payment.waiting(!handover.isOldAgentInUse())
    const outcome = await work(handover).finally(() => {
      if (!host.disposed()) {
        host.payment.waited()
      }
    })
    if (host.disposed()) {
      return { kind: 'closing' }
    }
    if (this.showsNeedsYou) {
      this.leaveNeedsYou()
    }
    if (outcome.kind === 'go-on' && outcome.isReplaced) {
      const { agentServices, attempts } = this.deps
      const { step } = agentServices?.agents.changes(this.loopId).at(-1) ?? {}
      attempts?.recordStep(this.loopId, step === 'reset' ? 'freshSession' : 'agentChanged')
      host.payment.agentReplaced()
      host.objective.agentReplaced()
      host.rereadUsageLimit()
      // the handover saw its composer, and nothing was sent to it yet
      Object.assign(host.session, { ...LAUNCHED_SESSION, starting: false })
    }
    return outcome
  }

  private leaveNeedsYou(): void {
    this.showsNeedsYou = false
    this.host.leaveNeedsYou('sending')
  }
}
