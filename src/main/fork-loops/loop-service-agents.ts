import type { LoopAgentsSummary } from '../../shared/fork-loops/loop-agent-report'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { relaunchAgentInNewTab } from './agent-session-relaunch'
import type { LoopAgentServices } from './loop-agent-services'
import { workingLoop } from './loop-agent-sessions'
import type { LoopCaller } from './loop-caller'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriver } from './loop-driver'
import type { LoopDriverDeps, LoopDriverRuntime } from './loop-driver-types'
import { settleByResuming } from './loop-person-resume'
import type { LoopStore } from './loop-store'

type ServiceAgents = {
  store: LoopStore
  runtime: LoopDriverRuntime
  driverDeps: Pick<LoopDriverDeps, 'agents' | 'agentServices'>
}

/** What a loop's agent plan asks of the service that owns the loop. */
export class LoopServiceAgents {
  constructor(private readonly deps: ServiceAgents) {}

  /** Refuses a new loop whose plan counts on other agents that can't work here. */
  async assertPlanFits(
    loop: Parameters<LoopAgentServices['assertSomeoneCanTakeOver']>[0]
  ): Promise<void> {
    await this.deps.driverDeps.agentServices?.assertSomeoneCanTakeOver(loop)
  }

  /**
   * The same for an edit of the plan. Asking the host takes time, so it answers with the loop as it
   * is by then, or fails when its settings moved.
   */
  async withFittingPlan(loop: StoredLoop, config: LoopConfig): Promise<StoredLoop> {
    if (!config.agents || structuralValuesEqual(config.agents, loop.config.agents)) {
      return loop
    }
    await this.assertPlanFits({ ...loop, config })
    const now = this.deps.store.getLoop(loop.id)
    if (
      !now ||
      now.state === 'completed' ||
      now.state === 'stopped' ||
      now.revisions.config !== loop.revisions.config
    ) {
      throw new LoopStoreError(
        'loop_changed',
        'The loop changed while its agents were checked. Check it, then try again.'
      )
    }
    return now
  }

  /** Runs `resume` with what a person settles by resuming, so neither is stored without the other. */
  resuming(loop: StoredLoop, caller: LoopCaller | undefined, resume: () => StoredLoop): StoredLoop {
    const { store, runtime, driverDeps } = this.deps
    const { agentServices } = driverDeps
    if (!agentServices) {
      return resume()
    }
    const { agents, reviews } = agentServices
    return agents.atomically(() => {
      settleByResuming({ loop, caller, runtime }, { loops: store, agents, reviews })
      return resume()
    })
  }

  hasOpenChange(loopId: string): boolean {
    return (this.deps.driverDeps.agents?.open(loopId) ?? null) !== null
  }

  /** A stop always wins, so what can't be dropped is only logged. */
  async dropOpenChange(driver: Pick<LoopDriver, 'abandonChange'>): Promise<void> {
    try {
      await driver.abandonChange()
    } catch (error) {
      console.warn('[loops] could not drop a change of agent:', error)
    }
  }

  /** Opens the tab of whoever works on the loop, and binds the loop to it. */
  async reopenTab(loop: StoredLoop): Promise<void> {
    const { store, runtime, driverDeps } = this.deps
    if (driverDeps.agents?.working(loop.id)?.state === 'releasing') {
      throw new LoopStoreError(
        'loop_invalid_transition',
        'This loop is changing its agent. Resume it, then open its tab.'
      )
    }
    const { agent, launchOverrides } = workingLoop(loop, driverDeps.agents)
    const tab = await relaunchAgentInNewTab(runtime, {
      worktreeId: loop.worktreeId,
      previousHandle: null,
      agent,
      title: loop.name,
      ...(launchOverrides ? { launchOverrides } : {})
    })
    try {
      store.updateLoop(loop.id, {
        tabId: tab.tabId,
        paneKey: tab.paneKey,
        ptyId: tab.ptyId,
        detached: false
      })
    } catch (error) {
      await runtime.closeTerminalTab?.(tab.handle).catch(() => undefined)
      throw error
    }
  }

  summary(loop: StoredLoop): LoopAgentsSummary | undefined {
    try {
      return this.deps.driverDeps.agentServices?.reports.summary(loop)
    } catch (error) {
      console.warn(`[loops] could not read the agents of loop ${loop.id}:`, error)
      return undefined
    }
  }
}
