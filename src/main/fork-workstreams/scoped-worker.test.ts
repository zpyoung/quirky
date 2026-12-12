import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { TaskRunRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { WorkstreamPipelinesDeps } from './pipeline-context'
import { makeStage } from './pipeline-test-fixtures'
import {
  createScopedWorker,
  type DispatchInput,
  type EvaluateSpec,
  type ScopedWorker,
  type ScopedWorkerDeps
} from './scoped-worker'
import { headOf } from './scoped-worker-git'
import { executeScopedWorkerOp } from './scoped-worker-peer'
import { bindPeerTaskPort, parsePeerPath, peerMemberPath } from './scoped-worker-peer-client'

type LaunchArgs = Parameters<WorkstreamPipelinesDeps['launchWorker']>[0]

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function commitAll(cwd: string, message: string): void {
  git(cwd, ['add', '-A'])
  git(cwd, ['commit', '--no-verify', '-m', message])
}

const member: Member = {
  hostId: LOCAL_EXECUTION_HOST_ID,
  workspaceKey: 'worktree:wt-1',
  ownership: 'owned',
  repoIdentity: 'repo-1',
  branch: 'feat/test',
  addedAt: '2026-12-07T00:00:00.000Z',
  addedBy: 'orchestrator'
}

const workstream: Workstream = {
  schemaVersion: 1,
  id: 'ws_0123456789',
  name: 'Test Workstream',
  slug: 'test-workstream',
  ownerHostId: LOCAL_EXECUTION_HOST_ID,
  home: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'folder:home-1', folderPath: '/tmp/home' },
  members: [member],
  anchorRepoId: null,
  tracker: null,
  branchBase: 'feat/test',
  orchestrator: {
    agent: 'claude',
    model: null,
    agentSessionId: 'orch-1',
    providerSessionId: null,
    state: 'running',
    restarts: []
  },
  runId: 'run-1',
  liaison: null,
  todos: [],
  activity: [],
  settings: { workerCap: 4, defaultWorkerAgent: 'claude' },
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z',
  archivedAt: null
}

const stage = makeStage({ id: 'implement', name: 'Implement' })
const cast = { agent: 'claude', model: 'opus', effort: 'high' } as const

let root = ''
let repo = ''
let userDataDir = ''
let launches: LaunchArgs[] = []
let worker: ScopedWorker

function useWorker(overrides: Partial<ScopedWorkerDeps> = {}): void {
  worker = createScopedWorker({
    launchWorker: async (args) => {
      launches.push(args)
      return { sessionId: `session-${launches.length}` }
    },
    userDataDir,
    now: () => new Date('2026-12-10T12:00:00.000Z'),
    newId: () => `id${launches.length}`,
    ...overrides
  })
}

function dispatchGit(overrides: Partial<DispatchInput> = {}): Promise<TaskRunRecord> {
  return headOf(repo).then((base) =>
    worker.dispatch({
      workstream,
      stage,
      member,
      memberPath: repo,
      memberKind: 'git',
      taskId: 'T1',
      kind: 'task',
      base,
      scopeFiles: ['app.txt'],
      contract: 'Bump app to v2',
      acceptance: [],
      cast,
      attempt: 1,
      heldLockPaths: new Set(),
      ...overrides
    })
  )
}

function worktreeOf(record: TaskRunRecord): string {
  if (!record.worktreePath) {
    throw new Error('record has no worktree')
  }
  return record.worktreePath
}

const gitSpec: EvaluateSpec = { scopeFiles: ['app.txt'], acceptance: [], memberKind: 'git' }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'scoped-worker-')))
  repo = join(root, 'repo')
  userDataDir = join(root, 'user-data')
  launches = []
  mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Test'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(join(repo, 'app.txt'), 'v1\n')
  writeFileSync(join(repo, 'other.txt'), 'other\n')
  commitAll(repo, 'init')
  useWorker()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('dispatch (git member)', () => {
  it('forks a worktree and branch from the base and records the head', async () => {
    const base = await headOf(repo)
    const record = await dispatchGit({ base })

    const expectedPath = join(
      userDataDir,
      'workstream-pipelines',
      'ws_0123456789',
      'tasks',
      'T1-a1'
    )
    expect(record).toMatchObject({
      status: 'running',
      attempt: 1,
      base,
      headAtDispatch: base,
      worktreePath: expectedPath,
      branch: 'quirky/ws_01234/T1-a1',
      sessionId: 'session-1',
      degraded: null
    })
    expect(git(expectedPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('quirky/ws_01234/T1-a1')
  })

  it('launches a writable non-interactive chat worker in the worktree with a boundary brief', async () => {
    const record = await dispatchGit({
      acceptance: ['pnpm exec vitest run app', 'test -f app.txt'],
      scopeFiles: ['app.txt', 'src/lib.ts']
    })

    expect(launches).toHaveLength(1)
    const launch = launches[0]
    expect(launch).toMatchObject({
      role: 'work',
      memberPath: record.worktreePath,
      readOnly: false,
      interactive: false,
      surface: 'chat',
      agent: 'claude',
      model: 'opus',
      effort: 'high',
      member
    })
    expect(launch.brief).toContain('T1')
    expect(launch.brief).toContain('Bump app to v2')
    expect(launch.brief).toContain('- pnpm exec vitest run app')
    expect(launch.brief).toContain('- test -f app.txt')
    expect(launch.brief).toContain('- src/lib.ts')
    expect(launch.brief).toContain('modify only these files')
    expect(launch.brief).toContain('BLOCKED')
    expect(launch.brief).toContain('Do not commit')
    expect(launch.brief).toContain('DONE | NEEDS_CONTEXT | BLOCKED | FAILED')
  })

  it('launches a fix task with the fix role', async () => {
    await dispatchGit({ kind: 'fix', taskId: 'F1' })

    expect(launches[0].role).toBe('fix')
  })

  it('throws scope_locked, without launching or forking, when a scope file is held', async () => {
    const attempt = dispatchGit({ heldLockPaths: new Set(['app.txt']) })

    await expect(attempt).rejects.toMatchObject({ code: 'scope_locked' })
    expect(launches).toEqual([])
    expect(existsSync(join(userDataDir, 'workstream-pipelines'))).toBe(false)
  })
})

describe('dispatch launch failure', () => {
  const launchError = new Error('launch refused')
  const failingLaunch = (): Promise<{ sessionId: string }> => Promise.reject(launchError)

  it('removes the new worktree and branch and rethrows the launch error', async () => {
    useWorker({ launchWorker: failingLaunch })

    await expect(dispatchGit()).rejects.toBe(launchError)

    expect(
      existsSync(join(userDataDir, 'workstream-pipelines', 'ws_0123456789', 'tasks', 'T1-a1'))
    ).toBe(false)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).toBe('')
  })

  it('keeps the reused worktree of a retry when the launch fails', async () => {
    const first = await dispatchGit()
    useWorker({ launchWorker: failingLaunch })

    await expect(dispatchGit({ attempt: 2, record: first })).rejects.toBe(launchError)

    expect(existsSync(worktreeOf(first))).toBe(true)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).not.toBe('')
  })

  it('rethrows the launch error even when cleanup also fails', async () => {
    useWorker({
      launchWorker: failingLaunch,
      git: { removeTaskWorktree: () => Promise.reject(new Error('cleanup failed')) }
    })

    await expect(dispatchGit()).rejects.toBe(launchError)
  })
})

describe('evaluateReturn (git member)', () => {
  it('accepts an in-scope change and commits exactly the audited tree', async () => {
    const base = await headOf(repo)
    const record = await dispatchGit({ base })
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, gitSpec)

    if (result.outcome !== 'accepted') {
      throw new Error(`expected accepted, got ${result.outcome}`)
    }
    expect(result.commit).toBe(await headOf(worktree))
    expect(git(worktree, ['rev-parse', 'HEAD^{tree}'])).toBe(result.treeHash)
    expect(git(worktree, ['rev-parse', 'HEAD^'])).toBe(base)
    expect(git(worktree, ['status', '--porcelain'])).toBe('')
    expect(result.record).toMatchObject({
      status: 'accepted',
      treeHash: result.treeHash,
      commit: result.commit
    })
    expect(await headOf(repo)).toBe(base)
  })

  it('reports head-moved when the worker committed in the worktree', async () => {
    const record = await dispatchGit()
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')
    commitAll(worktree, 'sneaky')

    expect(await worker.evaluateReturn(record, gitSpec)).toEqual({ outcome: 'head-moved' })
  })

  it('reports scope-violation, sorted, for an untracked out-of-scope file', async () => {
    const record = await dispatchGit()
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')
    writeFileSync(join(worktree, 'zeta.txt'), 'stray\n')
    mkdirSync(join(worktree, 'alpha'))
    writeFileSync(join(worktree, 'alpha', 'stray.txt'), 'stray\n')

    expect(await worker.evaluateReturn(record, gitSpec)).toEqual({
      outcome: 'scope-violation',
      outside: ['alpha/stray.txt', 'zeta.txt']
    })
  })

  it('checks head before scope', async () => {
    const record = await dispatchGit()
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'zeta.txt'), 'stray\n')
    commitAll(worktree, 'sneaky')

    expect(await worker.evaluateReturn(record, gitSpec)).toEqual({ outcome: 'head-moved' })
  })

  it('fails acceptance, then a retry reuses the worktree and branch', async () => {
    const first = await dispatchGit()
    const worktree = worktreeOf(first)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')

    const failed = await worker.evaluateReturn(first, { ...gitSpec, acceptance: ['false'] })
    expect(failed).toMatchObject({ outcome: 'acceptance-failed', command: 'false' })
    expect(git(worktree, ['status', '--porcelain'])).toBe('M app.txt')

    const retry = await dispatchGit({ attempt: 2, record: first })
    expect(retry).toMatchObject({
      attempt: 2,
      worktreePath: first.worktreePath,
      branch: first.branch,
      headAtDispatch: first.headAtDispatch,
      status: 'running'
    })
    expect(launches).toHaveLength(2)
    expect(launches[1].memberPath).toBe(first.worktreePath)

    const accepted = await worker.evaluateReturn(retry, { ...gitSpec, acceptance: ['true'] })
    expect(accepted.outcome).toBe('accepted')
  })

  it('runs acceptance in the worktree and reports the output tail', async () => {
    const record = await dispatchGit()
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, {
      ...gitSpec,
      acceptance: ['pwd && echo boom >&2 && exit 3']
    })

    if (result.outcome !== 'acceptance-failed') {
      throw new Error(`expected acceptance-failed, got ${result.outcome}`)
    }
    expect(result.outputTail).toContain(worktree)
    expect(result.outputTail).toContain('boom')
  })

  it('reuses a passed cache entry and records only new passes', async () => {
    const calls: string[] = []
    let secondShouldPass = false
    useWorker({
      runShellCommand: async (command) => {
        calls.push(command)
        const passes = command === 'first' || secondShouldPass
        return { exitCode: passes ? 0 : 1, timedOut: false, spawnError: false, output: '' }
      }
    })
    const record = await dispatchGit()
    writeFileSync(join(worktreeOf(record), 'app.txt'), 'v2\n')
    const spec = { ...gitSpec, acceptance: ['first', 'second'] }

    const failed = await worker.evaluateReturn(record, spec)
    if (failed.outcome !== 'acceptance-failed') {
      throw new Error(`expected acceptance-failed, got ${failed.outcome}`)
    }
    expect(failed.command).toBe('second')
    expect(Object.keys(failed.cacheUpdates)).toHaveLength(1)
    expect(Object.values(failed.cacheUpdates)[0]).toMatchObject({ status: 'passed', exitCode: 0 })

    secondShouldPass = true
    calls.length = 0
    const accepted = await worker.evaluateReturn(record, { ...spec, cache: failed.cacheUpdates })

    expect(calls).toEqual(['second'])
    if (accepted.outcome !== 'accepted') {
      throw new Error(`expected accepted, got ${accepted.outcome}`)
    }
    expect(Object.keys(accepted.cacheUpdates)).toHaveLength(1)
  })

  it('never caches a failed command', async () => {
    const record = await dispatchGit()
    writeFileSync(join(worktreeOf(record), 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, { ...gitSpec, acceptance: ['false'] })

    expect(result).toMatchObject({ outcome: 'acceptance-failed', cacheUpdates: {} })
  })

  it('reports tree-mismatch when acceptance leaves new files behind', async () => {
    const record = await dispatchGit()
    const worktree = worktreeOf(record)
    writeFileSync(join(worktree, 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, {
      ...gitSpec,
      acceptance: ['echo leak > leak.txt']
    })

    expect(result).toEqual({ outcome: 'tree-mismatch' })
  })

  it('reports tree-mismatch when a no-change task has acceptance write a file', async () => {
    const record = await dispatchGit()

    const result = await worker.evaluateReturn(record, {
      ...gitSpec,
      acceptance: ['echo leak > leak.txt']
    })

    expect(result).toEqual({ outcome: 'tree-mismatch' })
  })

  it('accepts a task that changed nothing without committing', async () => {
    const record = await dispatchGit()

    const result = await worker.evaluateReturn(record, gitSpec)

    if (result.outcome !== 'accepted') {
      throw new Error(`expected accepted, got ${result.outcome}`)
    }
    expect(result.commit).toBe(record.headAtDispatch)
  })
})

describe('merge', () => {
  async function acceptedTask(path = 'app.txt', content = 'v2\n'): Promise<TaskRunRecord> {
    const record = await dispatchGit({ scopeFiles: [path] })
    writeFileSync(join(worktreeOf(record), path), content)
    const result = await worker.evaluateReturn(record, { ...gitSpec, scopeFiles: [path] })
    if (result.outcome !== 'accepted') {
      throw new Error(`expected accepted, got ${result.outcome}`)
    }
    return result.record
  }

  const idle = (integrationHead: string) => ({
    repoPath: repo,
    integrationHead,
    isMemberBusy: () => false
  })

  it('merges the task branch with a merge commit and removes the worktree and branch', async () => {
    const record = await acceptedTask()
    const integrationHead = await headOf(repo)

    const result = await worker.merge(record, idle(integrationHead))

    if ('error' in result) {
      throw new Error(`expected merge, got ${result.error}`)
    }
    expect(result.mergeCommit).toBe(await headOf(repo))
    expect(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ')).toHaveLength(3)
    expect(git(repo, ['show', 'HEAD:app.txt'])).toBe('v2')
    expect(result.record).toMatchObject({ status: 'merged', mergeCommit: result.mergeCommit })
    expect(existsSync(worktreeOf(record))).toBe(false)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).toBe('')
  })

  it('returns success with cleanupError when removing the worktree fails after the merge', async () => {
    const record = await acceptedTask()
    const integrationHead = await headOf(repo)
    useWorker({ git: { removeTaskWorktree: () => Promise.reject(new Error('worktree busy')) } })

    const result = await worker.merge(record, idle(integrationHead))

    if ('error' in result) {
      throw new Error(`expected merge, got ${result.error}`)
    }
    expect(result.cleanupError).toBe('worktree busy')
    expect(result.mergeCommit).toBe(await headOf(repo))
    expect(existsSync(worktreeOf(record))).toBe(true)

    useWorker()
    await worker.discard(record, repo)
    expect(existsSync(worktreeOf(record))).toBe(false)
  })

  it('refuses with main-tree-moved when the integration head advanced', async () => {
    const record = await acceptedTask()
    const staleHead = await headOf(repo)
    writeFileSync(join(repo, 'other.txt'), 'changed\n')
    commitAll(repo, 'moved on')
    const head = await headOf(repo)

    expect(await worker.merge(record, idle(staleHead))).toEqual({ error: 'main-tree-moved' })
    expect(await headOf(repo)).toBe(head)
    expect(existsSync(worktreeOf(record))).toBe(true)
  })

  it('refuses with main-tree-dirty when the main tree has uncommitted changes', async () => {
    const record = await acceptedTask()
    const head = await headOf(repo)
    writeFileSync(join(repo, 'other.txt'), 'dirty\n')

    expect(await worker.merge(record, idle(head))).toEqual({ error: 'main-tree-dirty' })
    expect(await headOf(repo)).toBe(head)
    expect(git(repo, ['status', '--porcelain'])).toBe('M other.txt')
  })

  it('refuses with member-busy before checking the tree, awaiting an async check', async () => {
    const record = await acceptedTask()
    writeFileSync(join(repo, 'other.txt'), 'dirty\n')

    const result = await worker.merge(record, {
      repoPath: repo,
      integrationHead: 'not-the-head',
      isMemberBusy: async () => true
    })

    expect(result).toEqual({ error: 'member-busy' })
    expect(existsSync(worktreeOf(record))).toBe(true)
  })

  it('refuses with branch-moved when the branch no longer points at the audited commit', async () => {
    const record = await acceptedTask()
    const head = await headOf(repo)
    writeFileSync(join(worktreeOf(record), 'extra.txt'), 'late\n')
    commitAll(worktreeOf(record), 'after the audit')

    expect(await worker.merge(record, idle(head))).toEqual({ error: 'branch-moved' })
    expect(await headOf(repo)).toBe(head)
    expect(existsSync(worktreeOf(record))).toBe(true)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).not.toBe('')
  })

  it('returns conflict and leaves the main tree as it was', async () => {
    const record = await acceptedTask('app.txt', 'task version\n')
    writeFileSync(join(repo, 'app.txt'), 'main version\n')
    commitAll(repo, 'main edit')
    const head = await headOf(repo)

    expect(await worker.merge(record, idle(head))).toEqual({ error: 'conflict' })
    expect(await headOf(repo)).toBe(head)
    expect(git(repo, ['status', '--porcelain'])).toBe('')
    expect(existsSync(worktreeOf(record))).toBe(true)
  })
})

describe('discard', () => {
  it('removes the task worktree and branch', async () => {
    const record = await dispatchGit()

    await worker.discard(record, repo)

    expect(existsSync(worktreeOf(record))).toBe(false)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).toBe('')
  })
})

describe('folder member', () => {
  let folder = ''

  beforeEach(() => {
    folder = join(root, 'notes')
    mkdirSync(folder)
    writeFileSync(join(folder, 'plan.md'), 'draft\n')
    writeFileSync(join(folder, 'other.md'), 'other\n')
  })

  function dispatchFolder(): Promise<TaskRunRecord> {
    return worker.dispatch({
      workstream,
      stage,
      member,
      memberPath: folder,
      memberKind: 'folder',
      taskId: 'T2',
      kind: 'task',
      base: 'n/a',
      scopeFiles: ['plan.md'],
      contract: 'Finish the plan',
      acceptance: [],
      cast,
      attempt: 1,
      heldLockPaths: new Set()
    })
  }

  const folderSpec: EvaluateSpec = {
    scopeFiles: ['plan.md'],
    acceptance: [],
    memberKind: 'folder'
  }

  it('runs in place with no worktree and marks the record degraded', async () => {
    const record = await dispatchFolder()

    expect(record).toMatchObject({
      status: 'running',
      degraded: 'folder',
      branch: null,
      headAtDispatch: null,
      worktreePath: folder
    })
    expect(launches[0].memberPath).toBe(folder)
    expect(existsSync(join(folder, '.git'))).toBe(false)
  })

  it('accepts an in-scope change without a commit', async () => {
    const record = await dispatchFolder()
    writeFileSync(join(folder, 'plan.md'), 'final\n')

    const result = await worker.evaluateReturn(record, folderSpec)

    if (result.outcome !== 'accepted') {
      throw new Error(`expected accepted, got ${result.outcome}`)
    }
    expect(result.commit).toBeNull()
    expect(result.record).toMatchObject({ status: 'accepted', commit: null })
  })

  it('reports a scope violation for an out-of-scope edit and a new file', async () => {
    const record = await dispatchFolder()
    writeFileSync(join(folder, 'plan.md'), 'final\n')
    writeFileSync(join(folder, 'other.md'), 'tampered\n')
    writeFileSync(join(folder, 'new.md'), 'new\n')

    expect(await worker.evaluateReturn(record, folderSpec)).toEqual({
      outcome: 'scope-violation',
      outside: ['new.md', 'other.md']
    })
  })

  it('runs acceptance in the folder and fails closed', async () => {
    const record = await dispatchFolder()
    writeFileSync(join(folder, 'plan.md'), 'final\n')

    const result = await worker.evaluateReturn(record, {
      ...folderSpec,
      acceptance: ['grep -q final plan.md', 'false']
    })

    expect(result).toMatchObject({ outcome: 'acceptance-failed', command: 'false' })
  })

  it('reports tree-mismatch, not scope-violation, when acceptance writes a file in the folder', async () => {
    const record = await dispatchFolder()
    writeFileSync(join(folder, 'plan.md'), 'final\n')

    const result = await worker.evaluateReturn(record, {
      ...folderSpec,
      acceptance: ['echo leak > leak.md']
    })

    expect(result).toEqual({ outcome: 'tree-mismatch' })
  })

  it('does not try to remove a worktree when discarding', async () => {
    const record = await dispatchFolder()

    await worker.discard(record, folder)

    expect(existsSync(folder)).toBe(true)
  })
})

describe('peer member', () => {
  const peerHost = 'runtime:env-1'
  const peerMember: Member = { ...member, hostId: peerHost }
  let peerData = ''
  let ops: string[] = []
  let peerDown = false
  const peerPath = peerMemberPath('env-1', member.workspaceKey)

  beforeEach(() => {
    peerData = join(root, 'peer-data')
    ops = []
    peerDown = false
    // the loopback peer runs the real peer-side ops against the test repo
    bindPeerTaskPort({
      supportsPeerTasks: async () => true,
      call: async (_environmentId, workspaceKey, op, args) => {
        if (peerDown) {
          throw new Error('peer unreachable')
        }
        ops.push(op)
        return executeScopedWorkerOp(
          {
            userDataDir: peerData,
            resolveLocalWorkspace: () => ({
              kind: 'git',
              path: repo,
              repoId: 'repo-1',
              branch: null
            })
          },
          { workspaceKey, op, args }
        )
      }
    })
  })

  afterEach(() => bindPeerTaskPort(null))

  function dispatchPeer(): Promise<TaskRunRecord> {
    return dispatchGit({ member: peerMember, memberPath: peerPath })
  }

  function realWorktree(record: TaskRunRecord): string {
    const real = parsePeerPath(worktreeOf(record))?.worktreePath
    if (!real) {
      throw new Error('record has no peer worktree')
    }
    return real
  }

  it('forks the worktree on the peer and launches the session in it as a terminal worker', async () => {
    const base = await headOf(repo)

    const record = await dispatchPeer()

    const real = realWorktree(record)
    expect(real).toBe(join(peerData, 'workstream-pipelines', workstream.id, 'tasks', 'T1-a1'))
    expect(existsSync(real)).toBe(true)
    expect(record).toMatchObject({ status: 'running', headAtDispatch: base, degraded: null })
    expect(record.branch).toBe('quirky/ws_01234/T1-a1')
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject({ memberPath: real, surface: 'terminal', member: peerMember })
  })

  it('audits, acceptance-tests and commits on the peer, then merges and cleans up there', async () => {
    const base = await headOf(repo)
    const record = await dispatchPeer()
    writeFileSync(join(realWorktree(record), 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, {
      ...gitSpec,
      acceptance: ['grep -q v2 app.txt']
    })

    expect(result).toMatchObject({ outcome: 'accepted' })
    if (result.outcome !== 'accepted') {
      throw new Error('expected accepted')
    }
    expect(ops).toEqual(
      expect.arrayContaining(['head', 'changed-paths', 'audited-tree', 'run-acceptance', 'commit'])
    )

    const merged = await worker.merge(result.record, {
      repoPath: peerPath,
      integrationHead: base,
      isMemberBusy: () => false
    })

    if (!('mergeCommit' in merged)) {
      throw new Error(`expected a merge, got ${merged.error}`)
    }
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(merged.mergeCommit)
    expect(git(repo, ['show', 'HEAD:app.txt'])).toBe('v2')
    expect(existsSync(realWorktree(record))).toBe(false)
    expect(ops).toEqual(expect.arrayContaining(['merge', 'cleanup']))
  })

  it('reports an acceptance failure from the peer without committing', async () => {
    const record = await dispatchPeer()
    writeFileSync(join(realWorktree(record), 'app.txt'), 'v2\n')

    const result = await worker.evaluateReturn(record, { ...gitSpec, acceptance: ['false'] })

    expect(result).toMatchObject({ outcome: 'acceptance-failed', command: 'false' })
    expect(ops).not.toContain('commit')
  })

  it('discards the peer worktree and branch', async () => {
    const record = await dispatchPeer()

    await worker.discard(record, peerPath)

    expect(existsSync(realWorktree(record))).toBe(false)
    expect(git(repo, ['branch', '--list', 'quirky/*'])).toBe('')
  })

  it('rejects the dispatch without launching when the peer is unreachable', async () => {
    peerDown = true

    await expect(dispatchPeer()).rejects.toThrow('peer unreachable')

    expect(launches).toEqual([])
  })

  it('rejects an evaluation when the peer drops mid-audit, leaving the record to the caller', async () => {
    const record = await dispatchPeer()
    peerDown = true

    await expect(worker.evaluateReturn(record, gitSpec)).rejects.toThrow('peer unreachable')
  })
})
