import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, vi } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { HandoffResourceFound, HandoffResourceRef } from '../../packages/plugin-sdk/handoff'
import type { RaceBinding } from '../../shared/fork-loops/loop-race'
import type { LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import type { LoopCheckpointPolicy } from '../../shared/fork-loops/loop-checkpoint-policy'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { SetupRunPolicy } from '../../shared/quirky-yaml-hook-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { IterationSettlement } from './iteration-observer'
import { LoopPromptOutcomeUnknownError } from './loop-agent-session'
import { runLoopCheck } from './loop-check'
import { createLoopCheckpointRecording } from './loop-checkpoint-recording'
import { createWorkspace, improve, temporaryDirectory } from './loop-checkpoint.test-support'
import { LoopDatabase } from './loop-database'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver-types'
import { createHarness } from './loop-driver.test-support'
import { createLocalLoopFilesystem } from './loop-notes-file'
import type { StoredRace } from './loop-race-records'
import type { RaceControl } from './loop-race-runner'
import type { RaceSession, RaceSessions } from './loop-race-sessions'
import { RaceWorkspaces } from './loop-race-workspaces'
import { createRaceWorktrees, type RaceWorktreeRuntime } from './loop-race-worktrees'
import { LoopRaces } from './loop-races'
import { createLoopWorkspaceWriters } from './loop-workspace-writers'

export const LOOP = 'loop-1'
const HOME = 'repo-1::home'

/** What a scripted worker can see and do in its own worktree. */
export type WorkerHands = {
  lane: number
  root: string
  prompt: string
  read(path: string): string
  write(path: string, content: string): void
  git(...args: string[]): string
  signal: AbortSignal
  /** Has its agent ask a person something, or go on after an answer. */
  ask(isAsking: boolean): void
}
/** What it does in its turn. Answering `hangs` leaves it at work until someone stops it. */
export type WorkerScript = (hands: WorkerHands) => void | 'hangs' | Promise<void | 'hangs'>

type Agent = { binding: RaceBinding; lane: number; isAlive: boolean }

export function filesIn(root: string, env: NodeJS.ProcessEnv = {}) {
  return {
    read: (path: string): string => readFileSync(join(root, path), 'utf8'),
    write: (path: string, content: string): void => {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    },
    git: (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, ...env }
      })
  }
}

export const FILES = {
  'score.txt': '100\n',
  'valid.txt': 'yes\n',
  'src/app.ts': 'original\n',
  '.gitignore': 'author-only.txt\nbuild/\n'
}
/** Lower `score.txt` is better, and `valid.txt` has to say yes. */
export const scoring: AdaptiveLoopConfig = {
  ...improve,
  objective: {
    kind: 'improve',
    metric: { command: 'cat score.txt', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 5
  },
  constraints: [
    {
      id: 'valid',
      label: 'Still valid',
      probe: { kind: 'command', command: 'grep -q yes valid.txt', timeoutSeconds: 60 }
    }
  ]
}
export const scores =
  (score: number, more: Record<string, string> = {}): WorkerScript =>
  ({ write }) => {
    write('score.txt', `${score}\n`)
    for (const [path, content] of Object.entries(more)) {
      write(path, content)
    }
  }

/** Done once each of `files` says yes. */
export const passing = (...files: string[]): AdaptiveLoopConfig => ({
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: files.map((file) => ({
      id: file.replace('.', '-'),
      label: file,
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'command', command: `grep -q yes ${file}`, timeoutSeconds: 60 }
    }))
  }
})

export const policy: LoopCheckpointPolicy = {
  version: 1,
  explorationIterations: 0,
  recovery: 'ask'
}

/** Every file git would save, as a person would find it. */
export const stateOf = ({ workspace }: RaceWorld): Record<string, string> =>
  Object.fromEntries(
    workspace
      .git('ls-files', '-co', '--exclude-standard')
      .trim()
      .split('\n')
      .map((path) => [path, workspace.read(path)])
  )

/** Dies right after a commit, as a killed process does: nothing it owns works from then on. */
export class MortalDatabase extends LoopDatabase {
  isDead = false
  private guarded: ReturnType<LoopDatabase['connection']> | null = null

  constructor(
    directory: string,
    private readonly diesAfterCommit: (database: ReturnType<LoopDatabase['connection']>) => boolean
  ) {
    super(directory)
  }

  assertAlive(): void {
    if (this.isDead) {
      throw new Error('this process is dead')
    }
  }

  override connection(): ReturnType<LoopDatabase['connection']> {
    this.assertAlive()
    this.guarded ??= new Proxy(super.connection(), {
      get: (database, property) => {
        this.assertAlive()
        const value: unknown = Reflect.get(database, property, database)
        if (property === 'exec') {
          return (sql: string) => {
            database.exec(sql)
            if (sql === 'COMMIT' && this.diesAfterCommit(database)) {
              this.isDead = true
              throw new Error('this process is dead')
            }
          }
        }
        return typeof value === 'function' ? value.bind(database) : value
      }
    })
    return this.guarded
  }
}

/**
 * A repository, its worktrees and the agents in them. They outlive the host processes that
 * `connect` starts, the way real ones do.
 */
export function createRaceWorld(options: {
  files: Record<string, string>
  scripts: WorkerScript[]
  config?: Partial<LoopConfig>
  race?: Partial<LoopRaceConfig>
  /** What the repository's setup does in a new worktree; absent when it has none. */
  setup?: (root: string) => void
  queue?: string[]
}) {
  const workspace = createWorkspace('git', options.files)
  const profile = temporaryDirectory('profile')
  const worktreesRoot = temporaryDirectory('worktrees')
  const worktrees = new Map<string, { path: string; branch: string; comment: string }>()
  const agents: Agent[] = []
  const prompts: { lane: number; opId: string | null; text: string }[] = []
  const checks: { command: string; root: string; files: string[] }[] = []
  const world = {
    workspace,
    profile,
    worktrees,
    agents,
    prompts,
    checks,
    scripts: options.scripts,
    /** Runs before each check, in its worktree. */
    onCheck: (_command: string, _root: string): void => undefined,
    /** What Project Resources answers about an exact copy. */
    readCopy: async (_ref: HandoffResourceRef): Promise<HandoffResourceFound | null> => null,
    /** Lanes whose agent nobody sees end. */
    unseenLanes: new Set<number>(),
    /** Lanes whose session usage nobody can read, as with a model without a price. */
    unpricedLanes: [] as number[],
    setupPolicy: 'run-by-default' as SetupRunPolicy | null,
    /** The loop's workspace is a folder, which no repository settings are known for. */
    isFolder: false,
    config: {
      done: {},
      adaptive: improve,
      race: raceOf(options.scripts.length, options.race),
      ...options.config
    } satisfies Partial<LoopConfig>,
    queue: options.queue,
    setup: options.setup,
    /** Lanes whose agent can't be started. */
    brokenLanes: new Set<number>(),
    /** How far the clock has been put forward. */
    skippedMs: 0,
    worktreesRoot
  }
  return world
}

export type RaceWorld = ReturnType<typeof createRaceWorld>

/** Git decides which worker is ready first, so what stops a later one waits for all of them. */
export const onceAllWork =
  ({ prompts, scripts }: RaceWorld, script: WorkerScript): WorkerScript =>
  async (hands) => {
    await vi.waitFor(() => expect(prompts).toHaveLength(scripts.length), { timeout: 20_000 })
    return script(hands)
  }

const targetsOf = (world: RaceWorld, worktreeId: string): LoopTargets => {
  const root = worktreeId === HOME ? world.workspace.root : world.worktrees.get(worktreeId)?.path
  if (!root) {
    throw new Error(`no worktree ${worktreeId}`)
  }
  return {
    executionHostId: 'local',
    check: { type: 'local', cwd: root },
    workspace: {
      kind: world.isFolder ? 'folder' : 'git',
      workspacePath: root,
      fs: createLocalLoopFilesystem(),
      runGit: (args, gitOptions) =>
        gitExecFileAsync(args, {
          cwd: root,
          ...(gitOptions?.env ? { env: { ...process.env, ...gitOptions.env } } : {})
        })
    }
  }
}

/** One process of the host. Everything it stores is real; only the agents are scripted. */
export function connect(
  world: RaceWorld,
  options: {
    /** Asked after each commit; true kills this process on the spot. */
    diesAfterCommit?: ConstructorParameters<typeof MortalDatabase>[1]
    askEditors?: () => string[] | void
    limits?: LoopConfig['caps']
    /** Told whenever a race changed, as the service is. */
    changed?: (loopId: string) => void
    actsOnPlans?: Parameters<typeof createHarness>[0]['actsOnPlans']
  } = {}
) {
  const database = new MortalDatabase(world.profile, options.diesAfterCommit ?? (() => false))
  const base = createHarness({
    database,
    paid: true,
    config: { ...world.config, ...(options.limits ? { caps: options.limits } : {}) },
    loop: { worktreeId: HOME, state: 'paused' },
    ...(options.actsOnPlans ? { actsOnPlans: options.actsOnPlans } : {}),
    ...(world.queue ? { queue: world.queue } : {})
  })
  base.state.clock = Date.now()
  const now = (): number => Date.now() + world.skippedMs
  const targets = async (worktreeId: string) => {
    database.assertAlive()
    return targetsOf(world, worktreeId)
  }
  const tools: LoopEvidenceTools = {
    ...base.tools,
    snapshotTree: snapshotWorkingTree,
    diffTrees: diffSnapshots,
    runCheck: async (config, target, signal) => {
      const { cwd } = target.type === 'local' ? target : { cwd: '' }
      const command = config.done.check?.command ?? ''
      world.checks.push({
        command,
        root: cwd,
        files: readdirSync(cwd)
      })
      world.onCheck(command, cwd)
      return runLoopCheck({ config }, target, undefined, signal)
    }
  }
  const working: { paneKey: string }[] = []
  const recording = createLoopCheckpointRecording({
    database,
    loops: base.store,
    tools,
    targets: () => targets(HOME),
    artifactRoot: () => join(world.profile, 'artifacts'),
    exportRoot: () => join(world.profile, 'exports'),
    writers: {
      ...createLoopWorkspaceWriters({
        store: base.store,
        agentStatus: () => [],
        hasWorkingTerminalAgent: async () => false,
        workspaceRoot: () => world.workspace.root
      }),
      workingNow: () => working.map(({ paneKey }) => paneKey),
      workingNowOrShown: async () => working.map(({ paneKey }) => paneKey)
    },
    unsavedText: {
      collect: async () => ({
        texts: [],
        silentPaths: options.askEditors?.() ?? [],
        combinedDiffPaths: [],
        release: async () => undefined
      })
    },
    now
  })
  const { artifacts, checkpoints, races: store, restores, store: checkpointStore } = recording

  const runtime: RaceWorktreeRuntime = {
    createManagedWorktree: async ({ name, baseBranch = '', comment = '' }) => {
      database.assertAlive()
      const path = join(world.worktreesRoot, name)
      const id = `repo-1::${path}`
      const branch = `test/${name}`
      world.workspace.git('worktree', 'add', '-q', '-b', branch, path, baseBranch)
      world.worktrees.set(id, { path, branch, comment })
      const head = filesIn(path).git('rev-parse', 'HEAD').trim()
      const isSkipped = world.setupPolicy === 'skip-by-default'
      if (!isSkipped) {
        world.setup?.(path)
      }
      return {
        worktree: { id, path, git: { head } },
        ...(world.setup && isSkipped ? { warning: 'setup hook skipped; pass --setup run' } : {}),
        setupReceipt: {
          requested: 'inherit',
          hookFound: world.setup !== undefined,
          startupPolicy: 'wait-for-setup',
          state: world.setup === undefined ? 'not_configured' : isSkipped ? 'skipped' : 'running',
          ...(world.setup && !isSkipped ? { terminalHandle: `setup-${id}` } : {})
        }
      }
    },
    waitForSetupTerminalCompletion: async (handle) => ({ handle, exitCode: 0 }),
    listManagedWorktrees: async () => {
      database.assertAlive()
      return {
        worktrees: [...world.worktrees].map(([id, { path, comment }]) => ({ id, path, comment }))
      }
    },
    removeManagedWorktree: async (selector, options) => {
      database.assertAlive()
      await options?.confirmBeforeTeardown?.()
      const id = selector.replace(/^id:/, '')
      const row = world.worktrees.get(id)
      if (row) {
        world.workspace.git('worktree', 'remove', '--force', row.path)
        rmSync(row.path, { recursive: true, force: true })
        world.worktrees.delete(id)
        const head = world.workspace.git('rev-parse', row.branch).trim()
        return { preservedBranch: { branchName: row.branch, head } }
      }
      return {}
    },
    forceDeletePreservedBranch: async (_selector, branchName, head) => {
      world.workspace.git('update-ref', '-d', `refs/heads/${branchName}`, head)
      return { deleted: true }
    }
  }

  const stopAgent = (agent: Agent): boolean => {
    database.assertAlive()
    const isSeen = !world.unseenLanes.has(agent.lane)
    if (isSeen) {
      agent.isAlive = false
    }
    return isSeen
  }
  const sessions: RaceSessions = {
    refusal: async () => null,
    open: async ({ approach, worktreeId, title, env, onAsking }): Promise<RaceSession> => {
      database.assertAlive()
      const lane = Number(/worker (\d+)$/.exec(title)?.[1])
      if (world.brokenLanes.has(lane)) {
        throw new Error('the agent is not signed in')
      }
      const id = `${lane}-${world.agents.length + 1}`
      const agent: Agent = {
        lane,
        isAlive: true,
        binding: {
          agent: approach.agent,
          model: approach.model,
          effort: approach.effort,
          worktreeId,
          paneKey: `tab-${id}:leaf`,
          ptyId: `pty-${id}`,
          sessionId: `session-${id}`
        }
      }
      world.agents.push(agent)
      const sourceKey = `${agent.binding.agent}:${agent.binding.sessionId}`
      const root = targetsOf(world, worktreeId).workspace.workspacePath
      let prompt = ''
      return {
        binding: agent.binding,
        send: async (compose) => {
          database.assertAlive()
          const text = await compose()
          const sent = store.openRace(LOOP)
          const row = sent && store.workers(sent.id).find((worker) => worker.lane === lane)
          world.prompts.push({ lane, opId: row?.opId ?? null, text })
          prompt = text
          if (text.includes('unanswered')) {
            throw new LoopPromptOutcomeUnknownError('no answer')
          }
        },
        observe: async (signal): Promise<IterationSettlement> => {
          const script = world.scripts[lane - 1]
          const answer = await script?.({
            lane,
            root,
            prompt,
            signal,
            ask: onAsking,
            ...filesIn(root, env)
          })
          if (answer === 'hangs') {
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true })
              if (signal.aborted) {
                resolve()
              }
            })
            return { kind: 'aborted' }
          }
          return { kind: 'settled', settledAt: now() }
        },
        interrupt: async () => database.assertAlive(),
        stop: async () => stopAgent(agent),
        waitedMs: () => 0,
        sessionId: () => agent.binding.sessionId,
        readUsage: async () =>
          world.unpricedLanes.includes(lane) ? null : { sourceKey, costUsd: 0.25, isPartial: false }
      }
    },
    closeIn: async (worktreeId) =>
      world.agents
        .filter(({ binding, isAlive }) => isAlive && binding.worktreeId === worktreeId)
        .every(stopAgent),
    endLeftBehind: async ({ ptyId }) =>
      world.agents.filter(({ binding }) => binding.ptyId === ptyId).every(stopAgent)
  }
  const races = new LoopRaces({
    loops: base.store,
    store,
    ledger: base.ledger,
    tools,
    checkpoints,
    checkpointStore,
    restores,
    artifacts,
    sessions,
    workspaces: new RaceWorkspaces({
      store,
      worktrees: createRaceWorktrees(runtime),
      artifacts,
      tools,
      targets
    }),
    targets,
    readResource: (ref) => world.readCopy(ref),
    setupPolicy: (worktreeId) => {
      if (world.isFolder) {
        throw new Error(`no repository of ${worktreeId}`)
      }
      return world.setupPolicy
    },
    ...(base.deps.meterFor ? { meterFor: base.deps.meterFor } : {}),
    changed: options.changed ?? (() => undefined),
    now,
    sleep: (_ms) => new Promise((resolve) => setImmediate(resolve))
  })

  const control = new AbortController()
  const steering = { isPausing: false, isOver: false }
  const start = (request: Partial<Parameters<LoopRaces['request']>[1]> = {}): Promise<StoredRace> =>
    races.request(LOOP, {
      purpose: 'apply',
      trigger: 'person',
      compareWith: null,
      seen: null,
      ...request
    })
  const drive = (raceId: string, source: RaceControl['source'] = 'repeat'): Promise<StoredRace> =>
    races.run(raceId, {
      source,
      signal: control.signal,
      isPausing: () => steering.isPausing,
      isOver: () => steering.isOver
    })
  return {
    ...base,
    database,
    recording,
    races,
    raceStore: store,
    restores,
    checkpointStore,
    working,
    /** What a driver of this process measures and works with, all of it real. */
    evidence: { tools, targets, now },
    worktreeRuntime: runtime,
    sessions,
    steering,
    start,
    drive,
    /** From the request to wherever the race comes to rest. */
    race: async (): Promise<StoredRace> => drive((await start()).id),
    /** What a person's stop, or with `false` the app closing, does to a running race. */
    abort: (isOver = true): void => {
      steering.isOver = isOver
      control.abort()
    },
    workers: (raceId: string) => store.workers(raceId),
    applied: () => checkpointStore.listRestores(LOOP).filter(({ state }) => state === 'applied')
  }
}
export type RaceHost = ReturnType<typeof connect>

export { removeCheckpointDirectories } from './loop-checkpoint.test-support'
