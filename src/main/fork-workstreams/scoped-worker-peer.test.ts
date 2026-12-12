import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { GateRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import type { ResolvedLocalWorkspace } from './pipeline-gate-git'
import {
  executeScopedWorkerOp,
  type ScopedWorkerOp,
  type ScopedWorkerPeerDeps
} from './scoped-worker-peer'
import {
  createPeerTaskPort,
  bindPeerTaskPort,
  launchPathOf,
  parsePeerPath,
  peerGitMemberPath,
  peerMemberPath,
  peerWorktreePath,
  routeGitDirtyReader,
  routeGitHeadReader,
  routeScopedWorkerGit,
  routeTaskGraphEngine
} from './scoped-worker-peer-client'

const MEMBER_KEY = 'worktree:repo::/peer/api'
const FOLDER_KEY = 'folder:notes'
let root = ''
let memberPath = ''
let userData = ''
let taskWorktree = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'scoped-worker-peer-')))
  memberPath = join(root, 'api')
  userData = join(root, 'data')
  taskWorktree = join(userData, 'workstream-pipelines', 'ws_1', 'tasks', 'T1-a1')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const GATE_RECORD: GateRecord = {
  id: 'gate_1',
  kind: 'merge',
  memberKey: MEMBER_KEY,
  base: 'green',
  head: 'head',
  commands: ['pnpm build'],
  result: 'passed',
  via: 'local',
  ciRunUrl: null,
  failedCommand: null,
  outputTail: null,
  at: '2026-12-11T00:00:00.000Z'
}

function setup(workspace: ResolvedLocalWorkspace | null = gitWorkspace()) {
  const functions = {
    addTaskWorktree: vi.fn(async () => undefined),
    auditedTreeHash: vi.fn(async () => 'tree_1'),
    changedBetween: vi.fn(async () => ['src/a.ts']),
    changedPaths: vi.fn(async () => ['src/b.ts']),
    commitAudited: vi.fn(async () => ({ commit: 'commit_1' })),
    headOf: vi.fn(async () => 'head_1'),
    isClean: vi.fn(async () => true),
    mergeNoFf: vi.fn(async () => ({ mergeCommit: 'merge_1' })),
    removeTaskWorktree: vi.fn(async () => undefined),
    runShellCommand: vi.fn(async () => ({
      exitCode: 0,
      timedOut: false,
      spawnError: false,
      output: 'ok'
    })),
    runGateCommands: vi.fn(async () => ({ record: GATE_RECORD, cacheUpdates: {} }))
  }
  const deps: ScopedWorkerPeerDeps = {
    userDataDir: userData,
    resolveLocalWorkspace: vi.fn(() => workspace),
    newId: () => 'scratch',
    functions
  }
  const run = (op: ScopedWorkerOp, args: Record<string, unknown>, workspaceKey = MEMBER_KEY) =>
    executeScopedWorkerOp(deps, { workspaceKey, op, args })
  return { functions, deps, run }
}

/** Forks T1-a1 through the peer so it owns the worktree the following ops name. */
async function forkTask(run: ReturnType<typeof setup>['run']) {
  await run('fork', {
    workstreamId: 'ws_1',
    name: 'T1-a1',
    branch: 'quirky/ws_1/T1-a1',
    base: 'green'
  })
}

function gitWorkspace(): ResolvedLocalWorkspace {
  return { kind: 'git', path: memberPath, repoId: 'repo', branch: 'you/api' }
}

describe('executeScopedWorkerOp', () => {
  it('forks a task worktree under the peer own user data directory', async () => {
    const { functions, run } = setup()

    const result = await run('fork', {
      workstreamId: 'ws_1',
      name: 'T1-a1',
      branch: 'quirky/ws_1/T1-a1',
      base: 'green'
    })

    expect(result).toEqual({ worktreePath: taskWorktree })
    expect(functions.addTaskWorktree).toHaveBeenCalledWith(
      memberPath,
      taskWorktree,
      'quirky/ws_1/T1-a1',
      'green'
    )
  })

  it('reads the changes in a worktree, or between two commits of the member', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    expect(await run('changed-paths', { worktreePath: taskWorktree, base: 'green' })).toEqual([
      'src/b.ts'
    ])
    expect(functions.changedPaths).toHaveBeenCalledWith(taskWorktree, 'green')

    expect(await run('changed-paths', { base: 'green', to: 'head', paths: ['src'] })).toEqual([
      'src/a.ts'
    ])
    expect(functions.changedBetween).toHaveBeenCalledWith(memberPath, 'green', 'head', ['src'])
  })

  it('hashes the audited tree through a scratch index beside the worktree', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    expect(await run('audited-tree', { worktreePath: taskWorktree })).toEqual({
      treeHash: 'tree_1'
    })
    expect(functions.auditedTreeHash).toHaveBeenCalledWith(
      taskWorktree,
      join(userData, 'workstream-pipelines', 'ws_1', 'tasks', 'T1-a1.scratch.index')
    )
  })

  it('runs an acceptance command in the worktree', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    const outcome = await run('run-acceptance', {
      worktreePath: taskWorktree,
      command: 'pnpm test',
      timeoutSeconds: 60
    })

    expect(outcome).toMatchObject({ exitCode: 0, output: 'ok' })
    expect(functions.runShellCommand).toHaveBeenCalledWith('pnpm test', taskWorktree, 60)
  })

  it('commits the audited tree and merges a branch onto the member', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    expect(
      await run('commit', {
        worktreePath: taskWorktree,
        message: 'Task T1',
        expectedTree: 'tree_1'
      })
    ).toEqual({ commit: 'commit_1' })
    expect(functions.commitAudited).toHaveBeenCalledWith(taskWorktree, 'Task T1', 'tree_1')

    expect(await run('merge', { branch: 'quirky/ws_1/T1-a1' })).toEqual({ mergeCommit: 'merge_1' })
    expect(functions.mergeNoFf).toHaveBeenCalledWith(memberPath, 'quirky/ws_1/T1-a1')
  })

  it('runs a gate against the peer own member path, not one the caller names', async () => {
    const { functions, run } = setup()

    const result = await run('run-gate', {
      memberKey: MEMBER_KEY,
      kind: 'merge',
      base: 'green',
      commands: ['pnpm build'],
      ci: null,
      timeoutSeconds: 600,
      head: 'head',
      repoPath: '/elsewhere'
    })

    expect(result).toMatchObject({ record: { id: 'gate_1' } })
    expect(functions.runGateCommands).toHaveBeenCalledWith(
      expect.objectContaining({ repoPath: memberPath, commands: ['pnpm build'], head: 'head' })
    )
  })

  it('removes a task worktree with its branch', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    await run('cleanup', { worktreePath: taskWorktree, branch: 'quirky/ws_1/T1-a1' })

    expect(functions.removeTaskWorktree).toHaveBeenCalledWith(
      memberPath,
      taskWorktree,
      'quirky/ws_1/T1-a1'
    )
  })

  it('reads the head of the member or a worktree, and whether it is clean on request', async () => {
    const { functions, run } = setup()
    await forkTask(run)

    expect(await run('head', {})).toEqual({ head: 'head_1' })
    expect(functions.headOf).toHaveBeenLastCalledWith(memberPath)

    expect(await run('head', { worktreePath: taskWorktree, includeClean: true })).toEqual({
      head: 'head_1',
      clean: true
    })
    expect(functions.headOf).toHaveBeenLastCalledWith(taskWorktree)
    expect(functions.isClean).toHaveBeenCalledWith(taskWorktree)
  })

  it('refuses a worktree path outside the member repo and the peer task directory', async () => {
    const { functions, run } = setup()

    for (const worktreePath of ['/etc', '/peer/other', '../escape', join(userData, 'other')]) {
      await expect(run('head', { worktreePath })).rejects.toMatchObject({
        code: 'invalid_argument',
        reason: 'path_outside_member'
      })
    }
    await expect(
      run('cleanup', { worktreePath: join(userData, 'workstream-pipelines'), branch: null })
    ).rejects.toMatchObject({ reason: 'path_outside_member' })
    expect(functions.headOf).not.toHaveBeenCalled()
    expect(functions.removeTaskWorktree).not.toHaveBeenCalled()
  })

  it('refuses fork names that climb out of the task directory and refs that read as flags', async () => {
    const { functions, run } = setup()
    const fork = { workstreamId: 'ws_1', name: 'T1-a1', branch: 'quirky/ws_1/T1-a1', base: 'green' }

    for (const bad of [{ name: '../x' }, { workstreamId: 'a/b' }, { base: '--upload-pack=x' }]) {
      await expect(run('fork', { ...fork, ...bad })).rejects.toMatchObject({
        code: 'invalid_argument'
      })
    }
    await expect(
      run('changed-paths', { base: 'green', to: 'head', paths: ['../secret'] })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(run('merge', { branch: '-D' })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(functions.addTaskWorktree).not.toHaveBeenCalled()
    expect(functions.changedBetween).not.toHaveBeenCalled()
    expect(functions.mergeNoFf).not.toHaveBeenCalled()
  })

  it('refuses a workspace this host does not have, and a folder workspace', async () => {
    const unknown = setup(null)
    await expect(unknown.run('head', {})).rejects.toMatchObject({ reason: 'worker_not_member' })

    const folder = setup({ kind: 'folder', path: '/peer/notes' })
    await expect(folder.run('head', {}, FOLDER_KEY)).rejects.toMatchObject({
      reason: 'worker_not_member'
    })
    expect(folder.functions.headOf).not.toHaveBeenCalled()
  })
})

describe('createPeerTaskPort', () => {
  const CAPABILITY = 'workstream-pipelines-peer-tasks.v1'

  function portWith(
    hasCapability: (environmentId: string, capability: string) => Promise<boolean>
  ) {
    let clock = 1_000
    const callPeer = vi.fn(async () => ({ head: 'h' }))
    const port = createPeerTaskPort({
      capability: CAPABILITY,
      hasCapability,
      callPeer,
      now: () => clock
    })
    return { port, callPeer, advance: (ms: number) => (clock += ms) }
  }

  it('reports a runtime host that advertises the capability as supporting peer tasks', async () => {
    const hasCapability = vi.fn(async () => true)
    const { port } = portWith(hasCapability)

    expect(await port.supportsPeerTasks('runtime:env-1')).toBe(true)
    expect(hasCapability).toHaveBeenCalledWith('env-1', CAPABILITY)
  })

  it('caches the answer for 15 seconds, then asks again', async () => {
    const hasCapability = vi.fn(async () => true)
    const { port, advance } = portWith(hasCapability)

    await port.supportsPeerTasks('runtime:env-1')
    advance(14_999)
    await port.supportsPeerTasks('runtime:env-1')
    expect(hasCapability).toHaveBeenCalledTimes(1)

    advance(2)
    await port.supportsPeerTasks('runtime:env-1')
    expect(hasCapability).toHaveBeenCalledTimes(2)
  })

  it('treats an unreachable host as unable, and keeps that answer for the cache window', async () => {
    const hasCapability = vi.fn(async () => {
      throw new Error('unreachable')
    })
    const { port } = portWith(hasCapability)

    expect(await port.supportsPeerTasks('runtime:env-1')).toBe(false)
    expect(await port.supportsPeerTasks('runtime:env-1')).toBe(false)
    expect(hasCapability).toHaveBeenCalledTimes(1)
  })

  it('treats a host without the capability, or one that is not a runtime, as unable', async () => {
    const hasCapability = vi.fn(async () => false)
    const { port } = portWith(hasCapability)

    expect(await port.supportsPeerTasks('runtime:env-1')).toBe(false)
    expect(await port.supportsPeerTasks('local')).toBe(false)
    expect(await port.supportsPeerTasks('ssh:box')).toBe(false)
    expect(hasCapability).toHaveBeenCalledTimes(1)
  })

  it('sends an op to pipeline.scopedWorkerOp on the named environment', async () => {
    const { port, callPeer } = portWith(async () => true)

    await port.call('env-1', MEMBER_KEY, 'head', { worktreePath: '/wt' }, 5_000)

    expect(callPeer).toHaveBeenCalledWith(
      'env-1',
      'pipeline.scopedWorkerOp',
      { workspaceKey: MEMBER_KEY, op: 'head', args: { worktreePath: '/wt' } },
      5_000
    )
  })
})

describe('peer paths', () => {
  it('round-trips a member and a worktree through their tokens', () => {
    const member = peerMemberPath('env-1', MEMBER_KEY)
    const parsed = parsePeerPath(member)
    expect(parsed).toEqual({ environmentId: 'env-1', workspaceKey: MEMBER_KEY, worktreePath: null })
    if (!parsed) {
      throw new Error('expected a peer path')
    }

    const worktree = peerWorktreePath(parsed, taskWorktree)

    expect(parsePeerPath(worktree)).toEqual({ ...parsed, worktreePath: taskWorktree })
    expect(launchPathOf(worktree)).toBe(taskWorktree)
    expect(launchPathOf('/local/path')).toBe('/local/path')
    expect(parsePeerPath('/local/path')).toBeNull()
  })

  it('names a peer path only for a git worktree member on a paired runtime', () => {
    const member = (hostId: string, workspaceKey: WorkspaceKey): Member => ({
      hostId,
      workspaceKey,
      ownership: 'owned',
      repoIdentity: null,
      branch: null,
      addedAt: '2026-12-11T00:00:00.000Z',
      addedBy: 'orchestrator'
    })

    expect(peerGitMemberPath(member('runtime:env-1', MEMBER_KEY))).toBe(
      peerMemberPath('env-1', MEMBER_KEY)
    )
    expect(peerGitMemberPath(member('runtime:env-1', FOLDER_KEY))).toBeNull()
    expect(peerGitMemberPath(member('ssh:box', MEMBER_KEY))).toBeNull()
    expect(peerGitMemberPath(member('local', MEMBER_KEY))).toBeNull()
  })
})

describe('routed helpers', () => {
  afterEach(() => bindPeerTaskPort(null))

  it('sends a peer-token head, merge and gate to the peer and everything else to the local function', async () => {
    const call = vi.fn(async (_env: string, _key: string, op: string, _args: object) => {
      if (op === 'merge') {
        return { mergeCommit: 'merge_1' }
      }
      if (op === 'run-gate') {
        return { record: GATE_RECORD, cacheUpdates: {} }
      }
      return { head: 'peer_head', clean: false }
    })
    bindPeerTaskPort({ supportsPeerTasks: async () => true, call })
    const localHead = vi.fn(async () => 'local_head')
    const git = routeScopedWorkerGit({
      addTaskWorktree: vi.fn(async () => undefined),
      auditedTreeHash: vi.fn(async () => 'tree'),
      changedPaths: vi.fn(async () => []),
      commitAudited: vi.fn(async () => ({ commit: 'c' })),
      headOf: localHead,
      isClean: vi.fn(async () => true),
      mergeNoFf: vi.fn(async () => ({ mergeCommit: 'local_merge' })),
      removeTaskWorktree: vi.fn(async () => undefined)
    })
    const member = peerMemberPath('env-1', MEMBER_KEY)

    expect(await git.headOf(member)).toBe('peer_head')
    expect(await git.isClean(member)).toBe(false)
    expect(await git.mergeNoFf(member, 'branch')).toEqual({ mergeCommit: 'merge_1' })
    expect(await git.headOf('/local/repo')).toBe('local_head')
    expect(call).toHaveBeenCalledWith('env-1', MEMBER_KEY, 'merge', { branch: 'branch' }, undefined)

    const localGate = vi.fn()
    const engine = routeTaskGraphEngine({
      runGate: localGate,
      changedBetween: vi.fn(),
      commitsBetween: vi.fn(),
      listTestFiles: vi.fn(),
      grepFiles: vi.fn()
    })
    const outcome = await engine.runGate({
      repoPath: member,
      memberKey: MEMBER_KEY,
      kind: 'merge',
      base: 'green',
      commands: ['pnpm build'],
      ci: null,
      timeoutSeconds: 600,
      head: 'head',
      now: () => new Date()
    })
    expect(outcome.record.id).toBe('gate_1')
    expect(localGate).not.toHaveBeenCalled()
    const sent = call.mock.lastCall?.[3]
    expect(call.mock.lastCall?.[2]).toBe('run-gate')
    expect(sent).toMatchObject({ memberKey: MEMBER_KEY, commands: ['pnpm build'], head: 'head' })
    expect(sent).not.toHaveProperty('repoPath')
    expect(sent).not.toHaveProperty('now')
  })

  it('refuses a peer diff it cannot read, and reads peer test files as empty', async () => {
    bindPeerTaskPort({
      supportsPeerTasks: async () => true,
      call: async () => {
        throw new Error('peer unreachable')
      }
    })
    const engine = routeTaskGraphEngine({
      runGate: vi.fn(),
      changedBetween: vi.fn(),
      commitsBetween: vi.fn(),
      listTestFiles: vi.fn(),
      grepFiles: vi.fn()
    })
    const member = peerMemberPath('env-1', MEMBER_KEY)

    await expect(engine.changedBetween(member, 'a', 'b', ['src/x.ts'])).rejects.toMatchObject({
      reason: 'scoped_worker_unavailable'
    })
    expect(await engine.listTestFiles(member)).toEqual([])
  })

  it('reads a peer head or dirty state as unknown when the peer fails', async () => {
    bindPeerTaskPort({
      supportsPeerTasks: async () => true,
      call: async () => {
        throw new Error('peer unreachable')
      }
    })
    const member = peerMemberPath('env-1', MEMBER_KEY)

    expect(await routeGitHeadReader(async () => 'local')(member)).toBeNull()
    expect(await routeGitDirtyReader(async () => false)(member)).toBeNull()
    expect(await routeGitHeadReader(async () => 'local')('/repo')).toBe('local')
  })
})
