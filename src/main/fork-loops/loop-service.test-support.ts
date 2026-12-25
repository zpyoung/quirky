import { vi } from 'vitest'
import type {
  CheckOutcome,
  EvaluatorVerdict,
  LoopConfig,
  LoopCreateInput,
  LoopSnapshot,
  TreeSnapshot
} from '../../shared/fork-loops/loop-types'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import type {
  RuntimeTerminalCreate,
  RuntimeTerminalWait
} from '../../shared/runtime-terminal-contracts'
import type { IterationSettlement, ObserveIterationArgs } from './iteration-observer'
import { LoopDatabase, type LoopInsert } from './loop-database'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver'
import { LoopHandoffRecords } from './loop-handoff-records'
import { LoopService, type LoopServiceDeps, type LoopServiceRuntime } from './loop-service'
import { LoopStore } from './loop-store'

export const CONFIG: LoopConfig = {
  promptSource: { kind: 'repeat', body: 'fix the failing tests' },
  pacing: { kind: 'on-idle' },
  sessionPolicy: 'continue',
  done: { check: { command: 'pnpm test', timeoutSeconds: 60, runWhen: 'every-iteration' } },
  caps: {},
  noProgress: false,
  checkpointCommits: false,
  askBeforeNext: false,
  resumeAtLimitReset: false
}

export const PASS: CheckOutcome = {
  ran: true,
  pass: true,
  exitCode: 0,
  timedOut: false,
  stdoutTail: 'ok',
  stderrTail: '',
  durationMs: 1
}

export const INPUT: LoopCreateInput = {
  worktreeId: 'wt-1',
  name: 'Fix tests',
  agent: 'claude',
  preset: 'until-done',
  config: CONFIG
}

export type LoopServiceHarness = ReturnType<typeof createHarness>

const databases: LoopDatabase[] = []

export function closeHarnessDatabases(): void {
  for (const database of databases.splice(0)) {
    database.close()
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

type Options = {
  runtime?: 'full' | 'partial'
  evaluatorAvailable?: boolean
  hold?: boolean
  unverifiableFirst?: boolean
  workspace?: Partial<LoopTargets['workspace']>
}

export function createHarness(options: Options = {}) {
  const database = new LoopDatabase(':memory:')
  databases.push(database)
  const connection = vi.spyOn(database, 'connection')
  const state = { clock: 5_000_000, launches: 0 }
  const store = new LoopStore(database, () => state.clock)
  const panes = new Map<string, { handle: string; ptyId: string }>()
  const prompts: { handle: string; prompt: string }[] = []
  const gate = deferred<IterationSettlement>()

  const runtime = {
    launchAgentTerminal: vi.fn(async (): Promise<RuntimeTerminalCreate> => {
      state.launches += 1
      const id = state.launches
      panes.set(`tab-${id}:leaf-${id}`, { handle: `term-${id}`, ptyId: `pty-${id}` })
      return {
        handle: `term-${id}`,
        tabId: `tab-${id}`,
        paneKey: `tab-${id}:leaf-${id}`,
        ptyId: `pty-${id}`,
        worktreeId: 'wt-1',
        title: 'Fix tests'
      }
    }),
    closeTerminalTab: vi.fn(async (handle: string) => ({
      handle,
      tabId: 'tab',
      closeMode: 'tab' as const,
      ptyKilled: true
    })),
    focusTerminal: vi.fn(async (handle: string) => ({
      handle,
      tabId: 'tab-0',
      worktreeId: 'wt-1'
    })),
    sendTerminalAgentPrompt: vi.fn(async (handle: string, prompt: string) => {
      prompts.push({ handle, prompt })
      return {}
    }),
    waitForFreshWorkerComposer: async () => {
      throw new Error('timeout')
    },
    getTerminalHandleForPaneKey: (paneKey: string) => panes.get(paneKey)?.handle ?? null,
    getTerminalPtyIdForHandle: (handle: string) =>
      [...panes.values()].find((pane) => pane.handle === handle)?.ptyId ?? null,
    getPtyLivenessVerdict: vi.fn((ptyId: string): PtyLivenessVerdict => ({
      status: 'live',
      ptyIds: [ptyId]
    }))
  } satisfies LoopServiceRuntime

  const tools = {
    snapshotTree: vi.fn(async (): Promise<TreeSnapshot | null> => null),
    diffTrees: vi.fn(async () => ({ added: 0, removed: 0, files: [] })),
    runCheck: vi.fn(async () => PASS),
    evaluate: vi.fn(async (): Promise<EvaluatorVerdict> => ({ verdict: 'met', reason: 'ok' })),
    readUsage: vi.fn(async () => null),
    readUsageLimit: vi.fn(() => null)
  } satisfies LoopEvidenceTools

  const targets: LoopTargets = {
    executionHostId: 'local',
    check: { type: 'local', cwd: '/work' },
    workspace: {
      kind: 'git',
      workspacePath: '/work',
      fs: {
        readFile: async () => ({ content: '', isBinary: false }),
        writeFile: async () => undefined,
        createDir: async () => undefined,
        deletePath: async () => undefined,
        stat: async () => {
          throw new Error('missing')
        }
      },
      runGit: async () => ({ stdout: '.git/info/exclude', stderr: '' }),
      ...options.workspace
    }
  }

  let observeCalls = 0
  const observeIteration = vi.fn((args: ObserveIterationArgs): Promise<IterationSettlement> => {
    state.clock += 1000
    if (options.unverifiableFirst && observeCalls === 0) {
      observeCalls += 1
      return Promise.resolve({ kind: 'unverifiable' })
    }
    if (!options.hold) {
      return Promise.resolve({ kind: 'settled', settledAt: state.clock })
    }
    return new Promise((resolve) => {
      void gate.promise.then(resolve)
      args.signal.addEventListener('abort', () => resolve({ kind: 'aborted' }))
    })
  })

  const notifications: string[] = []
  const closeDatabase = vi.fn(() => database.close())
  const deps: LoopServiceDeps = {
    store,
    runtime: options.runtime === 'partial' ? {} : runtime,
    driverDeps: {
      handoffs: { records: new LoopHandoffRecords(database) },
      observer: { observeIteration },
      inputAttribution: { noteLoopWrite: vi.fn(), userIdleFor: () => true },
      tools,
      targets: async () => targets,
      now: () => state.clock,
      sleep: async (ms) => {
        state.clock += ms
      },
      pollMs: 10
    },
    notify: (_loop, event) => notifications.push(event),
    closeDatabase,
    isEvaluatorAvailable: () => options.evaluatorAvailable ?? true,
    now: () => state.clock,
    newId: (() => {
      let n = 0
      return () => `00000000-0000-4000-8000-00000000000${(n += 1)}`
    })()
  }
  const service = new LoopService(deps)
  const snapshots: LoopSnapshot[] = []
  service.onChange((snapshot) => snapshots.push(snapshot))

  const seed = (insert: Partial<LoopInsert> = {}) =>
    store.insertLoop({
      id: 'loop-seed',
      worktreeId: 'wt-1',
      workspaceKind: 'git',
      executionHostId: 'local',
      name: 'Seed',
      slug: 'seed-1',
      agent: 'claude',
      preset: 'until-done',
      config: CONFIG,
      state: 'paused',
      pauseReason: 'user',
      tabId: 'tab-0',
      paneKey: 'tab-0:leaf-0',
      ptyId: 'pty-0',
      ...insert
    })

  return {
    service,
    deps,
    database,
    store,
    runtime,
    tools,
    state,
    panes,
    prompts,
    snapshots,
    gate,
    observeIteration,
    notifications,
    closeDatabase,
    connection,
    seed,
    addPane: (paneKey: string, handle: string, ptyId: string) =>
      panes.set(paneKey, { handle, ptyId })
  }
}

export async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error instanceof Error && 'code' in error ? error.code : undefined
  }
  return undefined
}

export const waitOf = (answer: Partial<RuntimeTerminalWait>): RuntimeTerminalWait => ({
  handle: 'term-1',
  condition: 'tui-idle',
  satisfied: false,
  status: 'running',
  exitCode: null,
  ...answer
})

export const TRUST_DIALOG = waitOf({ blockedReason: 'agent-trust-workspace' })
export const COMPOSER = waitOf({ satisfied: true })

/** Answers each readiness poll in turn, recording the loop's state and prompt count before it. */
export function scriptReadiness(
  h: LoopServiceHarness,
  answers: (RuntimeTerminalWait | Error | (() => RuntimeTerminalWait))[]
) {
  const polls: [string | undefined, number][] = []
  const runtime: LoopServiceRuntime = h.runtime
  runtime.waitForTerminal = async () => {
    polls.push([h.store.listLoops()[0]?.state, h.prompts.length])
    const answer = answers.shift() ?? COMPOSER
    if (answer instanceof Error) {
      throw answer
    }
    return typeof answer === 'function' ? answer() : answer
  }
  return polls
}
