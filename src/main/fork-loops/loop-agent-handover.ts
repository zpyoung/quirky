import type { PauseReason } from '../../shared/fork-loops/loop-types'
import {
  LoopAgentChanger,
  type LoopAgentChangeControl,
  type LoopAgentChangePorts,
  type LoopAgentChangeRequest,
  type LoopAgentChangeResult
} from './loop-agent-change'
import { createAgentChangeTerminals } from './loop-agent-change-terminals'
import type { LoopAgentServices } from './loop-agent-services'
import type { LoopDriverDeps } from './loop-driver-types'
import { waitForInputIdle } from './loop-pane-activity'
import { FRESH_SESSION_HANDOFF, type LoopWorkerHandoffPort } from './loop-worker-handoff'

/** What the driver does once a change of agent is over. */
export type AgentHandoverOutcome =
  /** Decide again. With `replaced` another session works now, and `note` goes in its first prompt. */
  | { kind: 'go-on'; replaced: { note: string[] } | null }
  | { kind: 'pause'; reason: PauseReason; detail: string }
  /** Quirky is closing: return and store nothing. */
  | { kind: 'closing' }

const GO_ON: AgentHandoverOutcome = { kind: 'go-on', replaced: null }

function outcomeOf(result: LoopAgentChangeResult | null): AgentHandoverOutcome {
  switch (result?.kind) {
    case undefined:
    case 'kept':
      return GO_ON
    case 'changed':
      return { kind: 'go-on', replaced: { note: result.note } }
    // deciding again would only ask for the same change
    case 'refused':
      return { kind: 'pause', reason: 'ask-before-next', detail: result.reason }
    case 'blocked':
      return { kind: 'pause', reason: 'ask-before-next', detail: result.detail }
    case 'closing':
      return result
  }
}

/** One driver's side of changing its loop's agent. Only one change runs at a time. */
export class LoopAgentHandover {
  private readonly changer: LoopAgentChanger
  private readonly terminals: LoopAgentChangePorts
  private running: Promise<unknown> | null = null

  constructor(
    private readonly loopId: string,
    private readonly deps: Pick<
      LoopDriverDeps,
      'store' | 'runtime' | 'inputAttribution' | 'ledger' | 'sleep' | 'pollMs'
    > & {
      agentServices: Pick<LoopAgentServices, 'agents' | 'standings'>
      handoff?: LoopWorkerHandoffPort
    },
    private readonly driver: {
      now(): number
      watch: Parameters<typeof createAgentChangeTerminals>[0]['watch']
      control(): LoopAgentChangeControl
    }
  ) {
    const { store, runtime, inputAttribution, ledger, sleep, pollMs, agentServices } = deps
    const { now, watch } = driver
    this.terminals = createAgentChangeTerminals({
      runtime,
      inputAttribution,
      now,
      watch,
      ...(sleep ? { sleep } : {}),
      ...(pollMs === undefined ? {} : { pollMs })
    })
    this.changer = new LoopAgentChanger({
      loops: store,
      agents: agentServices.agents,
      ...(ledger ? { ledger } : {}),
      handoff: deps.handoff ?? FRESH_SESSION_HANDOFF,
      openFindings: (loop) => agentServices.standings.openFindings(loop),
      ports: this.terminals
    })
  }

  /** Whether the loop's tab is being changed, so nobody may open it anew. */
  isRunning(): boolean {
    return this.running !== null
  }

  /** Whether someone uses the agent that works now, so a change would only wait for them. */
  isOldAgentInUse(): boolean {
    const old = this.deps.agentServices.agents.working(this.loopId)
    return old !== null && this.terminals.isInUse(old)
  }

  /** Resolves once no change runs any more; a stop waits for it. */
  async idle(): Promise<void> {
    await this.running?.catch(() => undefined)
  }

  /**
   * Finishes or drops what a restart or a pause left. Call it on every start and resume before the
   * first decision, also for a loop whose plan is gone.
   */
  async settle(): Promise<AgentHandoverOutcome> {
    return outcomeOf(await this.exclusively((control) => this.changer.settle(this.loopId, control)))
  }

  /**
   * Carries a director's change out, between iterations. While someone uses the old agent it only
   * waits, and the loop decides again after that: a new agent started now would be dropped.
   */
  async change(request: LoopAgentChangeRequest): Promise<AgentHandoverOutcome> {
    return outcomeOf(
      await this.exclusively(async (control) =>
        (await this.waitedForOldAgent(control))
          ? null
          : this.changer.change(this.loopId, request, control)
      )
    )
  }

  /** Drops an open change of a loop that a person has stopped. */
  async abandon(): Promise<void> {
    await this.exclusively((control) => this.changer.abandon(this.loopId, control))
  }

  /** Whether someone used the old agent, so what the change rests on can be out of date by now. */
  private async waitedForOldAgent({ signal, isClosing }: LoopAgentChangeControl): Promise<boolean> {
    const old = this.deps.agentServices.agents.working(this.loopId)
    if (!old || !this.isOldAgentInUse()) {
      return false
    }
    const { onBlocked, onUnblocked } = this.driver.watch()
    let isBlocked = false
    await waitForInputIdle(this.deps, old.paneKey, signal, isClosing, (activity) => {
      const waitsForPerson = activity === 'awaiting-user'
      if (waitsForPerson !== isBlocked) {
        isBlocked = waitsForPerson
        if (waitsForPerson) {
          onBlocked('interactive-prompt')
        } else {
          onUnblocked()
        }
      }
    })
    return true
  }

  private async exclusively<T>(task: (control: LoopAgentChangeControl) => Promise<T>): Promise<T> {
    while (this.running) {
      await this.idle()
    }
    const work = task(this.driver.control())
    this.running = work
    try {
      return await work
    } finally {
      this.running = null
    }
  }
}
