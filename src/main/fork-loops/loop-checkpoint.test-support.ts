import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { vi } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopCheckpointPolicy } from '../../shared/fork-loops/loop-checkpoint-policy'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { createLoopCheckpointRecording } from './loop-checkpoint-recording'
import type { LoopDatabase } from './loop-database'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { createHarness, PASS } from './loop-driver.test-support'
import { createLocalLoopFilesystem } from './loop-notes-file'
import { createLoopOwnerDecisions, proposeLoopDecision } from './loop-owner-decisions'
import { restoreExecutor } from './loop-restore-decision'
import { LoopService } from './loop-service'
import { createLoopWorkspaceWriters } from './loop-workspace-writers'

type AgentRows = ReturnType<Parameters<typeof createLoopWorkspaceWriters>[0]['agentStatus']>

const directories: string[] = []

export function removeCheckpointDirectories(): void {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function temporaryDirectory(name: string): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), `loop-${name}-`)))
  directories.push(directory)
  return directory
}

/** Files in a real folder; `git` runs a real git there. */
export function createWorkspace(kind: 'git' | 'folder', files: Record<string, string>) {
  const root = temporaryDirectory('workspace')
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  for (const [path, content] of Object.entries(files)) {
    write(path, content)
  }
  if (kind === 'git') {
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.com')
    git('add', '-A')
    git('commit', '-q', '-m', 'start')
  }
  return {
    root,
    kind,
    git,
    write,
    read: (path: string): string => readFileSync(join(root, path), 'utf8'),
    remove: (path: string): void => rmSync(join(root, path))
  }
}

/** Lower is better; the metric is whatever number `score.txt` holds. */
export const improve: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'score', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 5
  }
}

/**
 * A real service, driver, store and workspace around a fake agent. `work` is what the agent does in
 * each iteration; `measure` runs whenever the host checks something, and may stand in for the score.
 */
export function createCheckpointHarness(options: {
  workspace: ReturnType<typeof createWorkspace>
  policy?: Partial<LoopCheckpointPolicy>
  adaptive?: AdaptiveLoopConfig
  config?: Partial<LoopConfig>
  work?: (() => void)[]
  measure?: (command: string) => string | void
  database?: LoopDatabase
  paid?: boolean
  /** Asks the owner about a restore, as the host does. Otherwise the loop only pauses. */
  asksOwner?: boolean
  profile?: string
  /** Folders of other workspaces, by id. */
  roots?: Record<string, string>
  /** Runs as the windows are asked for unsaved text; returns the paths that hold some. */
  askEditors?: () => string[] | void
}) {
  const { workspace } = options
  const profile = options.profile ?? temporaryDirectory('profile')
  /** `shown`: another pane whose agent reports nothing but shows that it is at work. */
  const agents: { rows: AgentRows; shown: boolean } = { rows: [], shown: false }
  const base = createHarness({
    ...(options.database ? { database: options.database } : {}),
    workspace: workspace.kind,
    paid: options.paid,
    config: {
      done: {},
      caps: { maxIterations: options.work?.length ?? 1 },
      adaptive: options.adaptive ?? improve,
      checkpoints: { version: 1, explorationIterations: 0, recovery: 'ask', ...options.policy },
      ...options.config
    }
  })
  // editor saves are kept under the real time
  base.state.clock = Date.now()
  base.steps.push(
    ...(options.work ?? []).map((work) => () => {
      work()
      return { kind: 'settled' as const, settledAt: base.state.clock }
    })
  )
  const tools: LoopEvidenceTools = {
    ...base.tools,
    snapshotTree: snapshotWorkingTree,
    diffTrees: diffSnapshots,
    runCheck: vi.fn(async ({ done }: LoopConfig) => {
      const command = done.check?.command ?? ''
      const reading = options.measure?.(command)
      return command === 'score'
        ? { ...PASS, stdoutTail: reading ?? workspace.read('score.txt') }
        : { ...PASS, pass: workspace.read('valid.txt').trim() === 'yes' }
    })
  }
  const targets = async (): Promise<LoopTargets> => ({
    executionHostId: 'local',
    check: { type: 'local', cwd: workspace.root },
    workspace: {
      kind: workspace.kind,
      workspacePath: workspace.root,
      fs: createLocalLoopFilesystem(),
      runGit:
        workspace.kind === 'git'
          ? (args, gitOptions) =>
              gitExecFileAsync(args, {
                cwd: workspace.root,
                ...(gitOptions?.env ? { env: { ...process.env, ...gitOptions.env } } : {})
              })
          : null
    }
  })
  const recording = createLoopCheckpointRecording({
    database: base.database,
    loops: base.store,
    tools,
    targets,
    artifactRoot: () => join(profile, 'artifacts'),
    exportRoot: () => join(profile, 'restored'),
    writers: createLoopWorkspaceWriters({
      store: base.store,
      agentStatus: () => agents.rows,
      hasWorkingTerminalAgent: async () => agents.shown,
      workspaceRoot: (id) => (id === 'wt-1' ? workspace.root : (options.roots?.[id] ?? null))
    }),
    unsavedText: {
      collect: async () => ({
        texts: [],
        silentPaths: options.askEditors?.() ?? [],
        combinedDiffPaths: [],
        release: async () => undefined
      })
    },
    now: () => base.state.clock
  })
  const now = (): number => base.state.clock
  const ownerDecisions = createLoopOwnerDecisions({
    database: base.database,
    executors: { restore: restoreExecutor(() => service.checkpoints()) },
    now
  })
  const service: LoopService = new LoopService({
    store: base.store,
    runtime: base.runtime,
    driverDeps: {
      ...base.deps,
      tools,
      targets,
      checkpoints: recording,
      ...(options.asksOwner
        ? {
            propose: (loopId, proposal) => {
              proposeLoopDecision(
                { database: base.database, store: base.store, now },
                loopId,
                proposal
              )
            }
          }
        : {})
    },
    ownerDecisions,
    notify: () => undefined,
    now
  })
  const settled = (): Promise<void> =>
    vi.waitFor(
      () => {
        if (base.row().state === 'running') {
          throw new Error('the loop is still running')
        }
      },
      { timeout: 20_000, interval: 10 }
    )
  return {
    ...base,
    workspace,
    profile,
    agents,
    evidence: tools,
    recording,
    ownerDecisions,
    service,
    checkpoints: service.checkpoints(),
    settled,
    /** The loop was inserted as running, so the service starts by pausing it. */
    run: async (): Promise<void> => {
      await service.resume('loop-1')
      await settled()
    }
  }
}
