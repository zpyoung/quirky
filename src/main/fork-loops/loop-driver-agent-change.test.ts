import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_DID_NOT_STOP,
  OWN_AGENT_DID_NOT_START
} from '../../shared/fork-loops/loop-agent-change-detail'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { replaceAgent, TO_SECOND } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { sessionBindingOf } from './loop-agent-sessions'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'
import {
  createPlannedLoop,
  editConfig,
  launchedAgents,
  openPanes,
  resume,
  type PlannedLoop
} from './loop-planned-driver.test-support'

afterEach(closeHarnessDatabases)

const takingTurns = (rotateEvery: number): LoopAgentPlan => ({
  ...TWO_AGENTS,
  exploration: 'keep-going',
  rotateEvery
})

const WITH_CRITIC: LoopAgentPlan = {
  ...TWO_AGENTS,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [{ id: 'diff', kind: 'diff' }],
    maxRounds: 2
  }
}

const handles = (h: PlannedLoop): string[] => h.prompts.map(({ handle }) => handle)
const changes = (h: PlannedLoop): string[] =>
  h.services.agents
    .changes('loop-1')
    .map(({ step, toMember, state }) => `${step} ${toMember} ${state}`)

/** How things stood at the moment each prompt was sent. */
function recordPrompts(h: PlannedLoop) {
  const send = h.runtime.sendTerminalAgentPrompt.getMockImplementation()
  const sent: { member: string; launches: number; open: string[]; prompt: string }[] = []
  h.runtime.sendTerminalAgentPrompt.mockImplementation(async (...args) => {
    const { agents } = h.services
    sent.push({
      member: agents.open('loop-1') ? 'changing' : (agents.working('loop-1')?.member ?? ''),
      launches: h.state.launches,
      open: openPanes(h),
      prompt: args[1]
    })
    return send?.(...args) ?? {}
  })
  return sent
}

/** Runs `act` while the next agent starts. */
function whileStarting(h: PlannedLoop, act: () => void): void {
  h.runtime.launchAgentTerminal.mockImplementationOnce(async () => {
    act()
    return h.runtime.createTerminal('id:wt-1', { startupAgent: 'codex' })
  })
}

describe('a loop whose progress stalled', () => {
  it('takes the steps of its plan in turn, with one agent at a time', async () => {
    const h = createPlannedLoop({ config: { caps: { maxIterations: 13 } } })
    const sent = recordPrompts(h)
    await h.run()

    expect(changes(h)).toEqual(['reset main done', 'new-approach main done', 'rotate second done'])
    expect(launchedAgents(h)).toEqual(['claude', 'codex'])
    expect(h.runtime.launchAgentTerminal.mock.calls[1]).toMatchObject([
      'id:wt-1',
      { launchOverrides: { model: 'gpt-5.5-codex' } }
    ])
    expect(new Set(handles(h))).toEqual(new Set(['term-0', 'term-1', 'term-2']))
    expect(sent.map(({ open }) => open.length)).toEqual(Array(13).fill(1))
    expect(sent.at(-1)?.open).toEqual(['pty-2'])
    expect(h.row()).toMatchObject({ agent: 'claude', pauseReason: 'cap-iterations' })
    expect(budgetOf(h).resets.used).toBe(2)
  })

  it('asks a person once every step its plan allows was taken', async () => {
    const h = createPlannedLoop({
      config: { agents: { ...TWO_AGENTS, exploration: 'new-approach', pool: [] } }
    })
    await h.run()
    expect(changes(h)).toEqual(['reset main done', 'new-approach main done'])
    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'no-progress',
      pauseDetail: 'approaches-tried'
    })
    expect(h.store.listDecisions('loop-1').at(-1)?.explanation).toMatchObject({
      outcome: 'best-effort',
      // shown as it is, so it says what is missing instead of naming the pause's code
      detail: expect.stringContaining('tests failed')
    })
  })

  it('takes a step when progress advice asks for help, and gives it time to work', async () => {
    const h = createPlannedLoop({
      config: {
        noProgress: false,
        referee: { version: 1, mode: 'act' },
        handoff: { version: 1, policy: 'adaptive' },
        budget: { maxResets: 0 },
        agents: { ...TWO_AGENTS, exploration: 'new-approach', pool: [] }
      }
    })
    await h.run()
    expect(changes(h)).toEqual(['new-approach main done'])
    expect(h.prompts[3]?.prompt).toContain('Use a different approach')
    // it was asked for after iteration 3, and gets as many iterations as the stall took
    expect(h.row()).toMatchObject({
      iterationsCompleted: 6,
      pauseReason: 'no-progress',
      pauseDetail: 'approaches-tried'
    })
  })

  it('still follows that advice when the agent it asks for does not start', async () => {
    const h = createPlannedLoop({
      config: {
        noProgress: false,
        referee: { version: 1, mode: 'act' },
        handoff: { version: 1, policy: 'adaptive' },
        caps: { maxIterations: 12 }
      }
    })
    const launch = h.runtime.launchAgentTerminal.getMockImplementation()
    h.runtime.launchAgentTerminal.mockImplementation(async () => {
      if (h.services.agents.open('loop-1') || !launch) {
        throw new Error('no terminal')
      }
      return launch()
    })
    await h.run()
    expect(changes(h)).toEqual(['new-approach main done', 'rotate second failed'])
    expect(h.row()).toMatchObject({
      iterationsCompleted: h.services.agents.changes('loop-1').at(-1)?.afterN,
      pauseReason: 'no-progress',
      pauseDetail: 'no-eligible-agent'
    })
  })
})

describe('an agent whose plan was removed', () => {
  it.each<[string, Partial<LoopConfig>]>([
    ['its goal stayed', { agents: undefined }],
    [
      'it became a Standard loop',
      {
        agents: undefined,
        adaptive: undefined,
        done: { check: { command: 'pnpm test', timeoutSeconds: 60, runWhen: 'every-iteration' } }
      }
    ]
  ])("gives the work back to the loop's own agent when %s", async (_name, removed) => {
    const h = createPlannedLoop({ config: { caps: { maxIterations: 1 } } })
    await replaceAgent(h, TO_SECOND, 0)
    await h.run()
    expect(handles(h)).toEqual(['term-1'])

    editConfig(h, { ...removed, caps: { maxIterations: 2 } })
    await resume(h)
    expect(handles(h)).toEqual(['term-1', 'term-2'])
    expect(launchedAgents(h)).toEqual(['claude', 'claude'])
    expect(h.services.agents.working('loop-1')).toMatchObject({ member: 'main', ptyId: 'pty-2' })
    // a person asked for it, so it is no reset
    expect(changes(h).at(-1)).toBe('rotate main done')
    expect(h.services.agents.changes('loop-1').at(-1)?.trigger.kind).toBe('settings')
  })

  it('waits for a person when the own agent does not start', async () => {
    const h = createPlannedLoop({ config: { caps: { maxIterations: 1 } } })
    await replaceAgent(h, TO_SECOND, 0)
    await h.run()
    editConfig(h, { agents: undefined, adaptive: undefined, caps: { maxIterations: 2 } })
    h.runtime.launchAgentTerminal.mockRejectedValue(new Error('claude is not installed'))
    await resume(h)
    expect(handles(h)).toEqual(['term-1'])
    expect(h.row()).toMatchObject({ state: 'paused', pauseDetail: OWN_AGENT_DID_NOT_START })
  })
})

describe('a restart while the agent is changed', () => {
  type OpenState = 'launching' | 'launched' | 'releasing' | 'blocked'

  async function stoppedWhile(state: OpenState): Promise<PlannedLoop> {
    const h = createPlannedLoop({ config: { caps: { maxIterations: 1 } } })
    await h.run()
    editConfig(h, { caps: { maxIterations: 2 } })
    const { agents, standings } = h.services
    const { to, ...request } = TO_SECOND
    const { member: toMember, permission } = to
    const binding = sessionBindingOf(
      h.row(),
      toMember,
      to.binding && { binding: to.binding, permission }
    )
    const change = agents.begin(
      'loop-1',
      { ...request, ...standings.basisOf(h.row()), toMember },
      binding
    )
    if (state !== 'launching') {
      const { tabId, paneKey, ptyId } = await h.runtime.launchAgentTerminal()
      agents.launched('loop-1', change, {
        tabId: tabId ?? null,
        paneKey: paneKey ?? null,
        ptyId: ptyId ?? null
      })
    }
    if (state === 'releasing' || state === 'blocked') {
      agents.releasing('loop-1', change)
    }
    if (state === 'blocked') {
      agents.blocked('loop-1', change, AGENT_DID_NOT_STOP)
    }
    return createPlannedLoop({ config: { caps: { maxIterations: 2 } } }, h)
  }

  it.each<[OpenState, string, string]>([
    ['launching', 'main', 'abandoned'],
    ['launched', 'main', 'abandoned'],
    ['releasing', 'second', 'done'],
    ['blocked', 'second', 'done']
  ])('settles one that was %s before anything is sent', async (state, member, settledAs) => {
    const h = await stoppedWhile(state)
    const sent = recordPrompts(h)
    await resume(h)
    expect(sent).toMatchObject([{ member, open: [expect.any(String)] }])
    expect(changes(h)).toEqual([`rotate second ${settledAs}`])
    expect(launchedAgents(h)).toEqual([])
  })

  it('waits for a person as long as nobody saw the old agent stop', async () => {
    const h = await stoppedWhile('releasing')
    h.runtime.closeTerminalTab.mockImplementation(async (handle) => ({
      handle,
      tabId: 'tab',
      closeMode: 'tab' as const,
      ptyKilled: false
    }))
    await resume(h)
    expect(h.prompts).toEqual([])
    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'ask-before-next',
      pauseDetail: AGENT_DID_NOT_STOP
    })
  })

  it('ends the loop when a stop comes in instead of asking about the old agent', async () => {
    const h = await stoppedWhile('releasing')
    h.runtime.closeTerminalTab.mockImplementation(async (handle) => {
      h.driver.requestStop('now')
      return { handle, tabId: 'tab', closeMode: 'tab' as const, ptyKilled: false }
    })
    await resume(h)
    expect(h.row().state).toBe('stopped')
    expect(h.services.agents.open('loop-1')).toBeNull()
  })
})

describe('a person during a change of agent', () => {
  const dueAfterOne = (): PlannedLoop =>
    createPlannedLoop({ config: { agents: takingTurns(1), caps: { maxIterations: 2 } } })

  it('keeps the old agent by pausing, and gets the change after resuming', async () => {
    const h = dueAfterOne()
    whileStarting(h, () => h.driver.requestPause())
    await h.run()
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'user', ptyId: 'pty-0' })
    expect(changes(h)).toEqual(['rotate second abandoned'])
    expect(openPanes(h)).toEqual(['pty-0'])

    await resume(h)
    expect(handles(h)).toEqual(['term-0', 'term-2'])
  })

  it.each(['after-iteration', 'now'] as const)(
    'keeps the old agent by stopping (%s)',
    async (mode) => {
      const h = dueAfterOne()
      whileStarting(h, () => h.driver.requestStop(mode))
      await h.run()
      expect(h.row()).toMatchObject({ state: 'stopped', ptyId: 'pty-0' })
      expect(changes(h)).toEqual(['rotate second abandoned'])
      expect(openPanes(h)).toEqual(['pty-0'])
      expect(handles(h)).toEqual(['term-0'])
    }
  )

  it('leaves the change to the next start when Quirky closes', async () => {
    const h = dueAfterOne()
    let closing: Promise<void> | null = null
    whileStarting(h, () => {
      closing = h.driver.shutdown()
    })
    await h.run()
    await closing
    expect(h.row().state).toBe('running')
    expect(changes(h)).toEqual(['rotate second launched'])
  })

  it('cannot open the tab anew meanwhile', async () => {
    const h = dueAfterOne()
    const reopened: Promise<boolean>[] = []
    whileStarting(h, () => {
      reopened.push(
        h.driver.reopenPane(async () => {
          await h.runtime.createTerminal('id:wt-1', { startupAgent: 'claude' })
        })
      )
    })
    await h.run()
    expect(await Promise.all(reopened)).toEqual([false])
    expect(h.state.launches).toBe(1)
  })

  it.each([
    ['types', false],
    ['is asked something', true]
  ])('who %s in the old terminal keeps it to themselves', async (_name, isAsked) => {
    const h = createPlannedLoop({ config: { caps: { maxIterations: 5 } } })
    const BUSY_MS = 5000
    let busyUntil = 0
    const isBusy = (): boolean => h.state.clock < busyUntil
    h.steps.push(
      ...Array.from({ length: 4 }, (_, index) => () => {
        busyUntil = index === 3 ? h.state.clock + BUSY_MS : 0
        return { kind: 'settled' as const, settledAt: h.state.clock }
      })
    )
    Object.assign(
      isAsked ? h.runtime : h.deps.inputAttribution,
      isAsked
        ? {
            getAgentStatusRowsForPane: (paneKey: string) =>
              paneKey === 'tab-0:leaf-0' && isBusy()
                ? [{ state: 'waiting', agentType: 'claude', interactivePrompt: 'Allow Bash?' }]
                : []
          }
        : { userIdleFor: () => !isBusy() }
    )
    let launchedAt = 0
    whileStarting(h, () => {
      launchedAt = h.state.clock
    })
    await h.run()

    expect(launchedAt).toBeGreaterThanOrEqual(busyUntil)
    expect(h.state.launches).toBe(1)
    expect(changes(h)).toEqual(['reset main done'])
    expect(handles(h).at(-1)).toBe('term-1')
    expect(h.notifications.filter(({ event }) => event === 'needs-you')).toHaveLength(
      isAsked ? 1 : 0
    )
    expect(h.row().state).toBe('paused')
    // the loop did nothing meanwhile, so it pays no time for it
    expect(h.row().externalWaitMs).toBeGreaterThanOrEqual(BUSY_MS)
  })
})

describe('a new session', () => {
  it('is charged once when a turn of the rotation is due and the advice is a fresh start', async () => {
    const h = createPlannedLoop({
      config: {
        noProgress: false,
        agents: takingTurns(3),
        handoff: { version: 1, policy: 'adaptive' },
        referee: { version: 1, mode: 'act' },
        caps: { maxIterations: 4 }
      }
    })
    const sent = recordPrompts(h)
    await h.run()
    expect(changes(h)).toEqual(['rotate second done'])
    expect(sent.map(({ launches }) => launches).slice(-2)).toEqual([2, 3])
    expect(budgetOf(h).resets.used).toBe(1)
  })

  const POLICIES = ['continue', 'handoff', 'evidence-only', 'clean', 'adaptive'] as const

  it.each(POLICIES)('is started once and gets the open findings under %s', async (policy) => {
    const h = createPlannedLoop({
      config: {
        agents: WITH_CRITIC,
        handoff: { version: 1, policy },
        caps: { maxIterations: 13 }
      }
    })
    h.steps.push(() => {
      h.services.reviews.file(
        'loop-1',
        {
          scope: 'loop',
          objectiveRevision: 1,
          iteration: { n: 1, attempt: 0 },
          builderSession: 1,
          input: 'tree:same',
          subject: 'digest',
          artifacts: [{ id: 'diff', kind: 'diff', text: 'total / count', unavailable: null }],
          critic: { agent: 'claude', model: 'opus', reportedModel: null },
          outcome: {
            answer: {
              objections: [
                {
                  claim: 'It divides by zero.',
                  requirement: 'an empty list has a mean of 0',
                  artifact: 'diff',
                  quote: 'total / count'
                }
              ]
            }
          }
        },
        { inputAfter: 'tree:same', restoreEpoch: 0 }
      )
      return { kind: 'settled', settledAt: h.state.clock }
    })
    const sent = recordPrompts(h)
    await h.run()

    const first = sent.findIndex(({ member }) => member === 'second')
    const [before, after] = [sent[first - 1], sent[first]]
    expect(before?.member).toBe('main')
    expect(before?.prompt).toContain('Use a different approach')
    expect(after?.launches).toBe((before?.launches ?? 0) + 1)
    expect(after?.prompt).toContain('It divides by zero.')
  })

  it.each(POLICIES)(
    'is used after a restart that came before its first prompt (%s)',
    async (policy) => {
      const config = { handoff: { version: 1, policy }, caps: { maxIterations: 1 } } as const
      const before = createPlannedLoop({ config })
      await before.run()
      await replaceAgent(before, TO_SECOND, 1)
      editConfig(before, { caps: { maxIterations: 2 } })
      const { launches } = before.state

      const h = createPlannedLoop({ config }, before)
      await resume(h)
      expect(h.state.launches).toBe(launches)
      expect(handles(h)).toEqual([`term-${launches}`])
      expect(h.prompts[0]?.prompt).toContain('You are replacing an earlier attempt')
    }
  )

  it('that crashes is started again as the same agent, and its own usage is read', async () => {
    const h = createPlannedLoop({
      config: { agents: takingTurns(1), caps: { maxIterations: 2 } }
    })
    const settled = { ending: { kind: 'settled' as const, settledAt: 1 } }
    scriptTurns(h, [settled, { ending: { kind: 'crashed', exitCode: 1 } }, settled])
    await h.run()
    expect(launchedAgents(h)).toEqual(['codex', 'codex'])
    expect(handles(h)).toEqual(['term-0', 'term-1', 'term-2'])
    expect(h.services.agents.sessions('loop-1').map(({ member }) => member)).toEqual([
      'main',
      'second',
      'second'
    ])
    const usageReads: unknown[][] = h.tools.readUsage.mock.calls
    const limitReads: unknown[][] = h.tools.readUsageLimit.mock.calls
    expect(usageReads.at(-1)?.[2]).toBe('codex')
    expect(limitReads.at(-1)?.[0]).toBe('codex')
  })
})

describe('a loop without an agent plan', () => {
  it.each([true, false])('runs the same on a host that acts on plans (goal: %s)', async (goal) => {
    const caps = { maxIterations: 6 }
    const run = async (actsOnPlans?: object) => {
      const h = createHarness({
        paid: true,
        config: goal ? adaptiveLoop({ caps, noProgress: true }) : { caps, noProgress: true },
        checks: Array(6).fill(FAIL),
        ...(actsOnPlans ? { actsOnPlans } : {})
      })
      await h.run()
      const { prompts, changes: published, notifications, state, gitCalls } = h
      return { prompts, published, notifications, state, gitCalls, row: h.row() }
    }
    expect(await run({})).toEqual(await run())
  })
})
