import { expect, vi } from 'vitest'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import { LoopBudgetStore } from './loop-budget-store'
import { budgetOf } from './loop-budget.test-support'
import type { LoopCaller } from './loop-caller'
import type { LoopDatabase } from './loop-database'
import { createHarness } from './loop-driver.test-support'
import { chatSourceKey, type FoundStart, type NestedAgents } from './loop-nested-agents'
import { LoopNestedWork, type LoopNestedWorkDeps, type NestedCaller } from './loop-nested-work'
import { LoopNestedWorkStore, type NestedSeen } from './loop-nested-work-store'
import { LoopService } from './loop-service'
import { LoopStore } from './loop-store'
import type { NestedAddress, NestedOrigin } from './loop-nested-start'

export const DESKTOP: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
export const LOOP_AGENT: NestedCaller = {
  kind: 'local-cli',
  paneKey: 'tab-0:leaf-0',
  terminalHandle: null,
  chatSessionId: null
}

export function chatAt(sessionId: string): NestedAddress {
  return {
    surface: 'chat',
    sessionId,
    handle: `handle-${sessionId}`,
    paneKey: null,
    workspaceId: 'wt-1',
    startedAt: '2026-12-24T10:00:00.000Z'
  }
}

type ScriptedAgent = { seen: NestedSeen; cost: ProviderSessionCost | null; stops: boolean }

/** Agents that a loop's agents started. They only do and say what the test does. */
export class ScriptedAgents implements NestedAgents {
  readonly stopped: string[] = []
  private readonly agents = new Map<string, ScriptedAgent>()

  constructor(readonly find: (origin: NestedOrigin) => Promise<FoundStart>) {}

  /** What the agent of this chat does and has cost; unknown cost unless given. */
  set(sessionId: string, change: Partial<ScriptedAgent>): void {
    this.agents.set(sessionId, { ...this.of(sessionId), ...change })
  }

  private of(sessionId: string): ScriptedAgent {
    return this.agents.get(sessionId) ?? { seen: 'working', cost: null, stops: true }
  }

  leadOf: NestedAgents['leadOf'] = (chatSessionId) => chatSessionId

  look: NestedAgents['look'] = async ({ address }) => this.of(address.sessionId).seen

  sourceOf: NestedAgents['sourceOf'] = ({ address }) => ({
    sourceKey: chatSourceKey(address.sessionId),
    workspaceId: address.workspaceId
  })

  costOf: NestedAgents['costOf'] = async ({ address }) => this.of(address.sessionId).cost

  stop: NestedAgents['stop'] = async ({ address }) => {
    this.stopped.push(address.sessionId)
    const { stops } = this.of(address.sessionId)
    if (stops) {
      this.set(address.sessionId, { seen: 'exited' })
    }
    return stops
  }
}

/** A real driver, service, ledger and database, whose loop pays for scripted agents. */
export function createNestedHarness(
  options: Parameters<typeof createHarness>[0],
  find?: (origin: NestedOrigin) => Promise<FoundStart>,
  scripted?: ScriptedAgents
) {
  const agents = scripted ?? new ScriptedAgents(find ?? (async () => 'unknown'))
  return { ...nestedHarnessWith(options, agents), agents }
}

/** The same with agents that a test brings along. */
export function nestedHarnessWith(
  options: Parameters<typeof createHarness>[0],
  agents: NestedAgents,
  raceWorkers: LoopNestedWorkDeps['raceWorkers'] = () => []
) {
  const h = createHarness({
    paid: true,
    tree: () => 'same',
    ...options,
    loop: { state: 'paused', pauseReason: 'user', ...options.loop }
  })
  const now = (): number => h.state.clock
  const store = new LoopNestedWorkStore(h.database)
  const workWith = (parts: Pick<LoopNestedWorkDeps, 'loops' | 'store' | 'budget'>) =>
    new LoopNestedWork({
      ensureStarted: () => {},
      ...parts,
      ledger: h.ledger,
      agents,
      raceWorkers,
      runtime: h.runtime,
      changed: () => {},
      now
    })
  const work = workWith({ loops: h.store, store, budget: new LoopBudgetStore(h.database, now) })
  h.deps.nestedWork = work
  const service = new LoopService({
    store: h.store,
    runtime: h.runtime,
    driverDeps: h.deps,
    notify: vi.fn(),
    now
  })
  return {
    ...h,
    work,
    /** The same host, whose loops are kept in another database. */
    workOver: (database: LoopDatabase) =>
      workWith({
        loops: new LoopStore(database, now),
        store: new LoopNestedWorkStore(database),
        budget: new LoopBudgetStore(database, now)
      }),
    nested: store,
    service,
    budget: () => budgetOf(h),
    /** Null while something it pays for has no known cost. */
    spentUsd: () => {
      const { spent } = budgetOf(h).costMicros
      return spent === null ? null : spent / 1_000_000
    },
    refusals: () =>
      h.ledger.events('loop-1').flatMap(({ kind, detail }) => (kind === 'refused' ? [detail] : [])),
    /** Runs the loop and leaves its agent in a turn that only a stop ends. */
    startTurn: async () => {
      h.steps.push(
        ({ signal }) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
          })
      )
      await service.resume('loop-1')
      await vi.waitFor(() => expect(h.observeIteration).toHaveBeenCalled())
    },
    /** An agent that one of the loop's agents starts with a command. */
    start: async (sessionId: string, caller: NestedCaller = LOOP_AGENT) => {
      const admission = await work.begin({
        origin: { kind: 'direct', launchId: `launch-${sessionId}` },
        agent: 'claude',
        model: null,
        cause: work.causeOf(caller)
      })
      if (admission.status === 'paid') {
        await admission.run.started(chatAt(sessionId))
      }
      return admission.status === 'refused' ? admission.reason : admission.status
    }
  }
}
