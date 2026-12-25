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

/** What a loop does next. Only the host takes the steps that `LoopAction` doesn't have. */
export type LoopStep = LoopAction | Extract<LoopAgentDirection, { kind: 'change-worker' }>

/** The step an agent plan takes in place of a decision; `again` when the loop has to decide anew. */
export async function directedStep(
  director: Pick<LoopAgentDirector, 'afterDecision'>,
  decided: Parameters<LoopAgentDirector['afterDecision']>[0],
  file: (explanation: ObjectiveExplanation) => void
): Promise<LoopStep | 'again' | null> {
  const direction = await director.afterDecision(decided)
  switch (direction.kind) {
    case 'proceed':
      return null
    case 'decide-again':
      return 'again'
    case 'pause': {
      const { explanation, ...paused } = direction
      if (explanation) {
        file(explanation)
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
  /** Set while the loop's pane is being opened anew. */
  reopening(): Promise<void> | null
  payment: Pick<LoopDriverPayment, 'waiting' | 'waited' | 'startupTimeMs' | 'agentReplaced'>
  objective: Pick<LoopObjectiveRunner, 'agentReplaced'>
  session: LoopSessionUse
  accrue(): void
  showPhase(phase: IterationPhase): void
  startHold(): void
  endHold(): void
  enterNeedsYou(reason: NeedsYouReason): void
  leaveNeedsYou(phase: IterationPhase): void
}

const GO_ON: AgentHandoverOutcome = { kind: 'go-on', replaced: null }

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
    if (this.halt.signal.aborted && !host.isHalting()) {
      this.halt = new AbortController()
    }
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
    if (outcome.kind === 'go-on' && outcome.replaced) {
      host.payment.agentReplaced()
      host.objective.agentReplaced()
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
