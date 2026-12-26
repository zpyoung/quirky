import { vi } from 'vitest'
import type {
  CheckOutcome,
  EvaluatorVerdict,
  LoopConfig,
  TreeSnapshot,
  UsageTotals
} from '../../shared/fork-loops/loop-types'
import type { RuntimeTerminalCreate } from '../../shared/runtime-terminal-contracts'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import { LoopAgentChangeStore } from './loop-agent-change-store'
import { createLoopAgentServices } from './loop-agent-services'
import { LoopAttemptRecorder } from './loop-attempt-recording'
import { LoopAttemptStore } from './loop-attempt-store'
import { createLoopCallMeter } from './loop-budget-call-meter'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { LoopBudgetStore } from './loop-budget-store'
import type { LoopCallRound } from './loop-call-meter'
import { LoopCheckpointStore } from './loop-checkpoint-store'
import { LoopDatabase, type LoopInsert, type StoredLoop } from './loop-database'
import {
  LoopDriver,
  type LoopDriverDeps,
  type LoopDriverRuntime,
  type LoopEvidenceTools
} from './loop-driver'
import type { IterationSettlement, ObserveIterationArgs } from './iteration-observer'
import type { LoopEvaluationArgs, LoopEvaluatorCli } from './loop-evaluator'
import { LoopHandoffRecords } from './loop-handoff-records'
import { refereeHandoffAdvice } from './loop-referee'
import { LoopRefereeRecords } from './loop-referee-records'
import { LoopStore } from './loop-store'

const BASE_CONFIG: LoopConfig = {
  promptSource: { kind: 'repeat', body: 'fix the failing tests' },
  pacing: { kind: 'on-idle' },
  sessionPolicy: 'fresh',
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
  durationMs: 5
}

export const FAIL: CheckOutcome = {
  ran: true,
  pass: false,
  exitCode: 1,
  timedOut: false,
  stdoutTail: 'expected 2 got 3',
  stderrTail: '',
  durationMs: 5
}

type Step =
  | IterationSettlement
  | ((args: ObserveIterationArgs) => Promise<IterationSettlement> | IterationSettlement)

export type Harness = ReturnType<typeof createHarness>

const databases: LoopDatabase[] = []

export function closeHarnessDatabases(): void {
  for (const database of databases.splice(0)) {
    database.close()
  }
}

/** A real driver and store over a fake agent, workspace and set of evidence tools. */
export function createHarness(options: {
  config?: Partial<LoopConfig>
  loop?: Partial<LoopInsert>
  checks?: CheckOutcome[]
  diffFiles?: string[]
  commit?: 'ok' | 'fail'
  queue?: string[]
  /** An earlier harness's database, to continue its loop in a new process. */
  database?: LoopDatabase
  /** The workspace's tree id now; by default every snapshot finds a new one. */
  tree?: () => string
  workspace?: 'git' | 'folder'
  flowQueries?: LoopDriverDeps['flowQueries']
  /** Gives the host a budget ledger and attempt history, which only adaptive loops write to. */
  paid?: boolean
  /** Lets the host act on agent plans; a critic's calls go to `critic`, so no model is started. */
  actsOnPlans?: { critic?: LoopEvaluatorCli }
}) {
  const database = options.database ?? new LoopDatabase(':memory:')
  databases.push(database)
  const state = { clock: 1_000_000, launches: 0 }
  const store = new LoopStore(database, () => state.clock)
  const config = { ...BASE_CONFIG, ...options.config }
  if (!store.getLoop('loop-1')) {
    store.insertLoop({
      id: 'loop-1',
      worktreeId: 'wt-1',
      workspaceKind: options.workspace ?? 'git',
      executionHostId: 'local',
      name: 'Fix tests',
      slug: 'fix-tests-1',
      agent: 'claude',
      preset: 'until-done',
      config,
      state: 'running',
      tabId: 'tab-0',
      paneKey: 'tab-0:leaf-0',
      ptyId: 'pty-0',
      ...options.loop
    })
    for (const body of options.queue ?? []) {
      store.applyQueueOp('loop-1', { op: 'add', body })
    }
  }

  const panes = new Map<string, { handle: string; ptyId: string }>([
    ['tab-0:leaf-0', { handle: 'term-0', ptyId: 'pty-0' }]
  ])
  const prompts: { handle: string; prompt: string }[] = []
  const gitCalls: string[][] = []
  const liveness: PtyLivenessVerdict[] = []
  const steps: Step[] = []
  const checks = [...(options.checks ?? [])]
  let tree = 0

  const launchPane = async (): Promise<RuntimeTerminalCreate> => {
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
  }

  const runtime = {
    launchAgentTerminal: vi.fn(launchPane),
    createTerminal: vi.fn(
      (_selector: string, _options: { startupAgent: string; rendererBacked?: boolean }) =>
        launchPane()
    ),
    closeTerminalTab: vi.fn(async (handle: string) => {
      for (const [key, pane] of panes) {
        if (pane.handle === handle) {
          panes.delete(key)
        }
      }
      return { handle, tabId: 'tab', closeMode: 'tab' as const, ptyKilled: true }
    }),
    sendTerminalAgentPrompt: vi.fn(
      async (
        handle: string,
        prompt: string,
        sendOptions: { beforeWrite?: (ptyId: string) => void | Promise<void> }
      ) => {
        await sendOptions.beforeWrite?.('pty')
        prompts.push({ handle, prompt })
        return {}
      }
    ),
    getTerminalHandleForPaneKey: (paneKey: string) => panes.get(paneKey)?.handle ?? null,
    getTerminalPtyIdForHandle: (handle: string) =>
      [...panes.values()].find((pane) => pane.handle === handle)?.ptyId ?? null,
    getPtyLivenessVerdict: vi.fn(
      (ptyId: string): PtyLivenessVerdict => liveness.shift() ?? { status: 'live', ptyIds: [ptyId] }
    ),
    readTerminal: vi.fn(async () => ({ tail: ['agent output'] })),
    sendTerminal: vi.fn(
      async (
        _handle: string,
        _action: { interrupt: true },
        sendOptions: { beforeWrite?: (ptyId: string) => void | Promise<void> }
      ) => {
        await sendOptions.beforeWrite?.('pty')
        return {}
      }
    ),
    waitForFreshWorkerComposer: async () => {
      throw new Error('timeout')
    },
    waitForTerminal: async (handle: string) => ({
      handle,
      condition: 'tui-idle' as const,
      satisfied: true,
      status: 'running' as const,
      exitCode: null
    })
  } satisfies LoopDriverRuntime

  const tools = {
    snapshotTree: vi.fn(async () => {
      if (options.workspace === 'folder') {
        return null
      }
      tree += 1
      return { treeId: options.tree?.() ?? `tree-${tree}`, headSha: 'head' }
    }),
    diffTrees: vi.fn(async (_before: TreeSnapshot, _after: TreeSnapshot) => ({
      added: 3,
      removed: 1,
      files: options.diffFiles ?? ['src/app.ts']
    })),
    runCheck: vi.fn(
      async (_config: LoopConfig, _target: unknown, _signal?: AbortSignal) => checks.shift() ?? PASS
    ),
    evaluate: vi.fn(async (_args: LoopEvaluationArgs): Promise<EvaluatorVerdict> => ({
      verdict: 'met',
      reason: 'ok'
    })),
    readUsage: vi.fn(async (): Promise<UsageTotals | null> => null),
    readSession: vi.fn((): string | null => null),
    readSessionUsage: vi.fn(
      async (_sessionId: string): Promise<{ costUsd: number | null; totalTokens: number } | null> =>
        null
    ),
    readUsageLimit: vi.fn((): ReturnType<LoopEvidenceTools['readUsageLimit']> => null)
  } satisfies LoopEvidenceTools

  const observeIteration = vi.fn(
    async (args: ObserveIterationArgs): Promise<IterationSettlement> => {
      state.clock += 1000
      const step = steps.shift() ?? { kind: 'settled' as const, settledAt: state.clock }
      return typeof step === 'function' ? step(args) : step
    }
  )

  const runGit = vi.fn(async (args: string[]) => {
    gitCalls.push(args)
    if (args[0] === 'commit' && options.commit === 'fail') {
      throw new Error('hook rejected the commit')
    }
    if (args[0] === 'status') {
      return { stdout: ' M src/app.ts\0', stderr: '' }
    }
    return { stdout: args[0] === 'rev-parse' ? 'abc123\n' : '', stderr: '' }
  })

  const changes: string[] = []
  const notifications: { event: string; detail?: string }[] = []
  const typing = { busy: 0 }
  const noteLoopWrite = vi.fn((_ptyId: string, _at: number) => undefined)
  const userInputSince = vi.fn((_ptyId: string, _since: number) => false)
  const logFiles = new Map<string, string>()
  const heldSinces: (number | null)[] = []
  const refereeRecords = new LoopRefereeRecords(database)
  const now = (): number => state.clock
  const ledger = new LoopBudgetLedger(database, new LoopBudgetStore(database, now), now)
  const attemptStore = new LoopAttemptStore(database)
  const attempts = new LoopAttemptRecorder({
    store,
    attempts: attemptStore,
    ledger,
    restores: new LoopCheckpointStore(database, now),
    now
  })
  const meterFor = (round: LoopCallRound) => createLoopCallMeter(ledger, round, now)
  const agentServices =
    options.actsOnPlans &&
    createLoopAgentServices({
      database,
      loops: store,
      attempts: attemptStore,
      recorder: attempts,
      ledger,
      sources: {
        detectInstalled: async () => ['claude', 'codex'],
        settings: () => ({}),
        readUsageLimit: () => null,
        acceptsOpenCodeModel: async () => false
      },
      meterFor,
      cli: options.actsOnPlans.critic ?? {
        run: () => Promise.reject(new Error('no test starts a model'))
      },
      now
    })
  const deps: LoopDriverDeps = {
    ...(options.paid ? { ledger, attempts, meterFor } : {}),
    ...(agentServices
      ? { agents: agentServices.agents, agentServices }
      : options.config?.agents
        ? { agents: new LoopAgentChangeStore(database, now) }
        : {}),
    store,
    runtime,
    observer: { observeIteration },
    inputAttribution: {
      noteLoopWrite,
      userInputSince,
      userIdleFor: () => {
        if (typing.busy > 0) {
          typing.busy -= 1
          return false
        }
        return true
      }
    },
    tools,
    handoffs: {
      records: new LoopHandoffRecords(database),
      advice: refereeHandoffAdvice(store, refereeRecords)
    },
    referee: { records: refereeRecords },
    targets: async () => ({
      executionHostId: 'local',
      check: { type: 'local', cwd: '/work' },
      workspace: {
        kind: options.workspace ?? 'git',
        workspacePath: '/work',
        fs: {
          readFile: async (path) => ({ content: logFiles.get(path) ?? '', isBinary: false }),
          writeFile: async (path, content) => {
            logFiles.set(path, content)
          },
          createDir: async () => undefined,
          deletePath: async () => undefined,
          stat: async (path) => {
            if (!logFiles.has(path)) {
              throw new Error('missing')
            }
            return { size: 0, type: 'file', mtime: 0, mtimeMs: 0 }
          }
        },
        runGit: options.workspace === 'folder' ? null : runGit
      }
    }),
    ...(options.flowQueries ? { flowQueries: options.flowQueries } : {}),
    changed: () => {
      heldSinces.push(driver.unverifiableSince())
      const row = store.getLoop('loop-1')
      const phase = driver.current()?.phase ?? '-'
      changes.push(`${row?.state}|${phase}|${row?.iterationsCompleted}`)
    },
    notify: (_loop, event, detail) => notifications.push({ event, detail }),
    now,
    sleep: async (ms) => {
      state.clock += ms
    },
    pollMs: 10
  }
  const driver = new LoopDriver('loop-1', deps)
  return {
    driver,
    deps,
    ledger,
    attempts,
    database,
    store,
    state,
    panes,
    runtime,
    tools,
    observeIteration,
    runGit,
    gitCalls,
    prompts,
    changes,
    notifications,
    steps,
    typing,
    noteLoopWrite,
    userInputSince,
    logFiles,
    heldSinces,
    liveness,
    row: (): StoredLoop => {
      const row = store.getLoop('loop-1')
      if (!row) {
        throw new Error('loop missing')
      }
      return row
    },
    run: async () => {
      driver.start()
      await driver.whenIdle()
    }
  }
}
