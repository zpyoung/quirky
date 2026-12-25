import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import type { LoopAgentServices } from './loop-agent-services'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop } from './loop-budget.test-support'
import { createHarness, FAIL, type Harness } from './loop-driver.test-support'

type HarnessOptions = Parameters<typeof createHarness>[0]
export type PlannedLoop = Harness & { services: LoopAgentServices }

/**
 * A real driver whose loop has an agent plan and a check that never passes. With `earlier` it is the
 * next process: the same database and terminals, and nothing that the last driver knew.
 */
export function createPlannedLoop(
  { config, ...options }: HarnessOptions = {},
  earlier?: Harness
): PlannedLoop {
  const h = createHarness({
    paid: true,
    tree: () => 'same',
    checks: Array(20).fill(FAIL),
    actsOnPlans: {},
    ...(earlier ? { database: earlier.database } : {}),
    ...options,
    config: adaptiveLoop({ agents: TWO_AGENTS, noProgress: true, ...config })
  })
  const { agentServices: services } = h.deps
  if (!services) {
    throw new Error('the host was built without agent services')
  }
  if (earlier) {
    Object.assign(h.state, earlier.state)
    h.panes.clear()
    earlier.panes.forEach((pane, key) => h.panes.set(key, pane))
  }
  h.runtime.getPtyLivenessVerdict.mockImplementation((ptyId): PtyLivenessVerdict => {
    const isOpen = [...h.panes.values()].some((pane) => pane.ptyId === ptyId)
    return isOpen ? { status: 'live', ptyIds: [ptyId] } : { status: 'exited' }
  })
  return { ...h, services }
}

/** What each agent was started with, oldest first. */
export function launchedAgents(h: Harness): unknown[] {
  const calls: unknown[][] = h.runtime.launchAgentTerminal.mock.calls
  return calls.map(([, options]) =>
    options && typeof options === 'object' && 'agent' in options ? options.agent : null
  )
}

export function openPanes(h: Harness): string[] {
  return [...h.panes.values()].map(({ ptyId }) => ptyId)
}

export function editConfig(h: Harness, patch: Partial<LoopConfig>): void {
  h.store.updateLoop('loop-1', { config: { ...h.row().config, ...patch } })
}

export async function resume(h: Harness): Promise<void> {
  h.store.updateLoop('loop-1', {
    state: 'running',
    pauseReason: null,
    pauseDetail: null,
    pauseRequested: false
  })
  h.driver.resume()
  await h.driver.whenIdle()
}
