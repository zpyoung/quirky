import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOP_USER_IDLE_MS } from './input-attribution'
import type { IterationSettlement } from './iteration-observer'
import { LoopDatabase } from './loop-database'
import { LoopDriver, type LoopDriverRuntime, type LoopEvidenceTools } from './loop-driver'
import type { LoopAgentStatusRow } from './loop-driver-types'
import { LoopHandoffRecords } from './loop-handoff-records'
import { LoopStore } from './loop-store'

const PANE_KEY = 'tab-0:leaf-0'
const PROMPT_OPEN_MS = 50
const NEVER = Number.POSITIVE_INFINITY

const databases: LoopDatabase[] = []

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

/** A two-iteration `continue` loop on a live agent; `afterFirstIteration` runs once that one settles. */
function createHarness(afterFirstIteration: () => void = () => undefined) {
  const clock = { now: 1_000_000 }
  const database = new LoopDatabase(':memory:')
  databases.push(database)
  const store = new LoopStore(database, () => clock.now)
  store.insertLoop({
    id: 'loop-1',
    worktreeId: 'wt-1',
    workspaceKind: 'folder',
    executionHostId: 'local',
    name: 'Fix tests',
    slug: 'fix-tests-1',
    agent: 'claude',
    preset: 'interval',
    config: {
      promptSource: { kind: 'repeat', body: 'fix the failing tests' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'continue',
      done: {},
      caps: { maxIterations: 2 },
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    state: 'running',
    tabId: 'tab-0',
    paneKey: PANE_KEY,
    ptyId: 'pty-0'
  })

  const panes = new Map([[PANE_KEY, { handle: 'term-0', ptyId: 'pty-0' }]])
  const rows: { row: LoopAgentStatusRow; until: number }[] = []
  const notifications: { event: string; detail?: string }[] = []
  const lastUserInput: { at: number | null } = { at: null }
  let screenClosedAt = Number.POSITIVE_INFINITY
  const prompts: { handle: string; prompt: string }[] = []
  const runtime = {
    launchAgentTerminal: vi.fn(async () => {
      panes.set('tab-1:leaf-1', { handle: 'term-1', ptyId: 'pty-1' })
      return {
        handle: 'term-1',
        tabId: 'tab-1',
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        worktreeId: 'wt-1',
        title: 'Fix tests'
      }
    }),
    closeTerminalTab: vi.fn(async (handle: string) => ({
      handle,
      tabId: 'tab-0',
      closeMode: 'tab' as const,
      ptyKilled: true
    })),
    sendTerminalAgentPrompt: vi.fn(
      async (
        handle: string,
        prompt: string,
        options: { beforeWrite?: (ptyId: string) => void | Promise<void> }
      ) => {
        await options.beforeWrite?.('pty-0')
        prompts.push({ handle, prompt })
        return {}
      }
    ),
    getTerminalHandleForPaneKey: (paneKey: string) => panes.get(paneKey)?.handle ?? null,
    getTerminalPtyIdForHandle: (handle: string) =>
      [...panes.values()].find((pane) => pane.handle === handle)?.ptyId ?? null,
    getAgentStatusRowsForPane: (paneKey: string) =>
      paneKey === PANE_KEY
        ? rows.filter(({ until }) => clock.now < until).map(({ row }) => row)
        : [],
    releaseDismissedClaudeDialog: vi.fn(() => clock.now >= screenClosedAt)
  } satisfies LoopDriverRuntime
  const tools: LoopEvidenceTools = {
    snapshotTree: async () => null,
    diffTrees: async () => null,
    runCheck: vi.fn(),
    evaluate: vi.fn(),
    readUsage: async () => null,
    readUsageLimit: () => null
  }
  let settledCount = 0
  const driver = new LoopDriver('loop-1', {
    store,
    runtime,
    observer: {
      observeIteration: async (): Promise<IterationSettlement> => {
        clock.now += 1000
        settledCount += 1
        if (settledCount === 1) {
          afterFirstIteration()
        }
        return { kind: 'settled', settledAt: clock.now }
      }
    },
    inputAttribution: {
      noteLoopWrite: () => undefined,
      userIdleFor: (_ptyId, ms) =>
        lastUserInput.at === null ||
        clock.now < lastUserInput.at ||
        clock.now - lastUserInput.at >= ms,
      userInputSince: (_ptyId, since) =>
        lastUserInput.at !== null && clock.now >= lastUserInput.at && lastUserInput.at >= since
    },
    tools,
    handoffs: { records: new LoopHandoffRecords(database) },
    targets: async () => {
      throw new Error('no targets')
    },
    changed: () => undefined,
    notify: (_loop, event, detail) => notifications.push({ event, detail }),
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms
    },
    pollMs: 10
  })
  return {
    driver,
    clock,
    store,
    panes,
    prompts,
    runtime,
    notifications,
    /** Shows `row` on the loop's first pane and returns when it clears. */
    showRow: (row: LoopAgentStatusRow, openMs = PROMPT_OPEN_MS): number => {
      const until = clock.now + openMs
      rows.push({ row: { receivedAt: clock.now, ...row }, until })
      return until
    },
    /** The user presses a key at `at`; `closes` says whether that put Claude's composer back. */
    pressKey: (at: number, closes: boolean): void => {
      lastUserInput.at = at
      screenClosedAt = closes ? at : Number.POSITIVE_INFINITY
    },
    attempts: () =>
      store.listIterations('loop-1').map(({ n, attempt, endReason }) => [n, attempt, endReason]),
    startOf: (n: number) => store.listIterations('loop-1').find((row) => row.n === n)?.startedAt,
    run: async () => {
      driver.start()
      await driver.whenIdle()
    }
  }
}

describe('LoopDriver while the live agent waits for the user', () => {
  it.each<LoopAgentStatusRow>([
    { state: 'waiting', interactivePrompt: 'Allow Bash?' },
    { state: 'waiting', agentType: 'claude' },
    { state: 'waiting', agentType: 'antigravity', toolName: 'ask_permission' },
    { state: 'blocked' }
  ])('holds the next iteration until the prompt of %o clears', async (row) => {
    let clearsAt = 0
    const h = createHarness(() => {
      clearsAt = h.showRow(row)
    })

    await h.run()

    expect(h.startOf(2)).toBe(clearsAt)
    expect(h.attempts()).toEqual([
      [1, 0, 'settled'],
      [2, 0, 'settled']
    ])
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-0', 'term-0'])
    expect(h.notifications).toEqual([
      { event: 'needs-you', detail: 'interactive-prompt' },
      { event: 'cap-reached', detail: 'cap-iterations' }
    ])
  })

  it('goes on once the user declined a prompt whose row never clears', async () => {
    let declinedAt = 0
    const h = createHarness(() => {
      h.showRow({ state: 'waiting', agentType: 'claude', interactivePrompt: 'Allow Bash?' }, NEVER)
      declinedAt = h.clock.now + 30
      h.pressKey(declinedAt, true)
    })

    await h.run()

    expect(h.startOf(2)).toBe(declinedAt + LOOP_USER_IDLE_MS)
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-0', 'term-0'])
    expect(h.notifications.filter(({ event }) => event === 'needs-you')).toHaveLength(1)
  })

  it('stays visible as needing the user when a key press left the dialog open', async () => {
    const h = createHarness(() => {
      h.showRow({ state: 'waiting', agentType: 'claude', interactivePrompt: 'Allow Bash?' }, NEVER)
      h.pressKey(h.clock.now + 30, false)
    })
    h.runtime.releaseDismissedClaudeDialog.mockImplementation(() => {
      if (h.runtime.releaseDismissedClaudeDialog.mock.calls.length === 100) {
        expect(h.store.getLoop('loop-1')?.state).toBe('needs-you')
        h.driver.requestStop('after-iteration')
      }
      return false
    })

    await h.run()

    expect(h.prompts).toHaveLength(1)
    expect(h.store.getLoop('loop-1')?.state).toBe('stopped')
    expect(h.notifications.filter(({ event }) => event === 'needs-you')).toHaveLength(1)
  })

  it.each<LoopAgentStatusRow>([
    { state: 'waiting', mainAgent: { state: 'done' }, lastAssistantMessage: 'Should I go on?' },
    { state: 'waiting', interactivePrompt: 'Allow Bash?', restoredUnconfirmed: true }
  ])('does not hold on %o, which shows no live prompt', async (row) => {
    let clearsAt = 0
    const h = createHarness(() => {
      clearsAt = h.showRow(row)
    })

    await h.run()

    expect(h.startOf(2)).toBe(clearsAt - PROMPT_OPEN_MS)
  })

  it('relaunches a dead agent whose prompt row was left behind', async () => {
    let clearsAt = 0
    const h = createHarness(() => {
      clearsAt = h.showRow({ state: 'waiting', interactivePrompt: 'Allow Bash?' })
      h.panes.delete(PANE_KEY)
    })

    await h.run()

    expect(h.startOf(2)).toBe(clearsAt - PROMPT_OPEN_MS)
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-0', 'term-1'])
  })

  it('retries in the same session when the runtime refuses the write for an open dialog', async () => {
    const h = createHarness()
    h.store.addSteerNote('loop-1', 'prefer small diffs')
    h.runtime.sendTerminalAgentPrompt
      .mockRejectedValueOnce(new Error('agent_prompt_blocked'))
      .mockRejectedValueOnce(new Error('agent_prompt_blocked'))

    await h.run()

    expect(h.attempts()).toEqual([
      [1, 0, 'settled'],
      [2, 0, 'settled']
    ])
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-0', 'term-0'])
    expect(h.prompts[0]?.prompt).toContain('prefer small diffs')
    expect(h.notifications.map(({ event }) => event)).toEqual(['needs-you', 'cap-reached'])
    expect(h.runtime.closeTerminalTab).not.toHaveBeenCalled()
  })

  it('does not paste twice when the dialog opens after the paste', async () => {
    const h = createHarness()
    h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async (_handle, _prompt, options) => {
      await options.beforeWrite?.('pty-0')
      throw new Error('agent_prompt_blocked')
    })

    await h.run()

    expect(h.attempts()[0]).toEqual([1, 0, 'crashed'])
    expect(h.prompts.map((sent) => sent.handle)).toEqual(['term-1', 'term-1'])
  })
})
