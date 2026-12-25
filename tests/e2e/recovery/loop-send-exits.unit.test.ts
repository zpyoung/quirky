import { expect, it, onTestFinished } from 'vitest'
import { LoopDatabase } from '../../../src/main/fork-loops/loop-database'
import { LoopDriver, type LoopDriverDeps } from '../../../src/main/fork-loops/loop-driver'
import { LoopHandoffRecords } from '../../../src/main/fork-loops/loop-handoff-records'
import { LoopStore } from '../../../src/main/fork-loops/loop-store'
import { recordObservation } from './recovery-observation'

const LOOP = 'loop-1'

/** Runs a one-iteration Loop in a plain folder whose first send fails, before or after writing. */
async function runLoopWithFailedSend(failure: 'before writing' | 'after writing') {
  const database = new LoopDatabase(':memory:')
  onTestFinished(() => database.close())
  let clock = 1_000_000
  const store = new LoopStore(database, () => clock)
  store.insertLoop({
    id: LOOP,
    worktreeId: 'folder:notes',
    workspaceKind: 'folder',
    executionHostId: 'local',
    name: 'Tidy notes',
    slug: 'tidy-notes-1',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'tidy the notes' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: failure === 'after writing' ? 'fresh' : 'continue',
      done: { check: { command: 'true', timeoutSeconds: 60, runWhen: 'every-iteration' } },
      caps: {},
      noProgress: false,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    state: 'running',
    tabId: 'tab-0',
    paneKey: 'tab-0:leaf-0',
    ptyId: 'pty-0'
  })
  store.addSteerNote(LOOP, 'prefer small diffs')

  const panes = new Map([['tab-0:leaf-0', { handle: 'session-0', ptyId: 'pty-0' }]])
  const delivered: string[] = []
  const prompts: string[] = []
  const files = new Map<string, string>()
  let sends = 0
  const runtime: LoopDriverDeps['runtime'] = {
    launchAgentTerminal: async () => {
      const id = panes.size
      const pane = { handle: `session-${id}`, ptyId: `pty-${id}` }
      panes.set(`tab-${id}:leaf-${id}`, pane)
      return {
        ...pane,
        tabId: `tab-${id}`,
        paneKey: `tab-${id}:leaf-${id}`,
        worktreeId: 'folder:notes',
        title: 'Tidy notes'
      }
    },
    closeTerminalTab: async (handle) => ({
      handle,
      tabId: 'tab-0',
      closeMode: 'tab',
      ptyKilled: true
    }),
    sendTerminalAgentPrompt: async (handle, prompt, options) => {
      sends += 1
      if (sends === 1 && failure === 'before writing') {
        throw new Error('terminal_not_writable')
      }
      await options.beforeWrite?.('pty')
      delivered.push(handle)
      prompts.push(prompt)
      if (sends === 1) {
        throw new Error('terminal_handle_stale')
      }
    },
    getTerminalHandleForPaneKey: (paneKey) => panes.get(paneKey)?.handle ?? null,
    getTerminalPtyIdForHandle: (handle) =>
      [...panes.values()].find((pane) => pane.handle === handle)?.ptyId ?? null,
    getPtyLivenessVerdict: (ptyId) => ({ status: 'live', ptyIds: [ptyId] }),
    readTerminal: async () => ({ tail: [] }),
    waitForTerminal: async (handle) => ({
      handle,
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
  }
  const driver = new LoopDriver(LOOP, {
    store,
    runtime,
    observer: { observeIteration: async () => ({ kind: 'settled', settledAt: (clock += 1000) }) },
    inputAttribution: { noteLoopWrite: () => {}, userIdleFor: () => true },
    tools: {
      snapshotTree: async () => null,
      diffTrees: async () => null,
      runCheck: async () => ({
        ran: true,
        pass: true,
        exitCode: 0,
        timedOut: false,
        stdoutTail: '',
        stderrTail: '',
        durationMs: 1
      }),
      evaluate: async () => ({ verdict: 'met', reason: 'done' }),
      readUsage: async () => null,
      readUsageLimit: () => null
    },
    handoffs: { records: new LoopHandoffRecords(database) },
    targets: async () => ({
      executionHostId: 'local',
      check: { type: 'local', cwd: '/notes' },
      workspace: {
        kind: 'folder',
        workspacePath: '/notes',
        runGit: null,
        fs: {
          readFile: async (path) => ({ content: files.get(path) ?? '', isBinary: false }),
          writeFile: async (path, content) => void files.set(path, content),
          createDir: async () => {},
          deletePath: async () => {},
          stat: async () => ({ size: 0, type: 'file', mtime: 0, mtimeMs: 0 })
        }
      }
    }),
    changed: () => {},
    notify: () => {},
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    pollMs: 10
  })
  const observe = () => ({
    delivered: [...delivered],
    prompts: [...prompts],
    sessionsStarted: panes.size - 1,
    endings: store.listIterations(LOOP).map(({ n, attempt, endReason }) => [n, attempt, endReason]),
    state: store.getLoop(LOOP)?.state,
    pauseReason: store.getLoop(LOOP)?.pauseReason
  })
  driver.start()
  await driver.whenIdle()
  return {
    ...observe(),
    resume: async () => {
      driver.resume()
      await driver.whenIdle()
      return observe()
    }
  }
}

it('delivers a Loop prompt once when the first send fails before writing', async () => {
  const loop = await runLoopWithFailedSend('before writing')

  expect(loop.delivered).toEqual(['session-1'])
  expect(loop.state).toBe('completed')
  recordObservation({
    request: 'native Loop prompt',
    owner: 'local folder',
    exit: 'before intent',
    lost: 'reply',
    outcome: 'driver retries in a fresh session, one prompt delivered',
    counters: { sessionsStarted: loop.sessionsStarted, promptsDelivered: loop.delivered.length }
  })
})

it('pauses instead of sending a Loop prompt again when the send writes it and then fails', async () => {
  const loop = await runLoopWithFailedSend('after writing')

  expect(loop.delivered).toEqual(['session-0'])
  expect(loop.sessionsStarted).toBe(0)
  expect(loop.endings).toEqual([[1, 0, 'interrupted']])
  expect(loop.state).toBe('paused')
  expect(loop.pauseReason).toBe('unverifiable')
  recordObservation({
    request: 'native Loop prompt',
    owner: 'local folder',
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'driver pauses the loop and sends nothing more until a person resumes',
    counters: { sessionsStarted: loop.sessionsStarted, promptsDelivered: loop.delivered.length }
  })

  const resumed = await loop.resume()

  expect(resumed.delivered).toEqual(['session-0', 'session-1'])
  expect(resumed.prompts[1]).toContain('prefer small diffs')
  expect(resumed.endings).toEqual([
    [1, 0, 'interrupted'],
    [1, 1, 'settled']
  ])
})
