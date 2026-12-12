import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeScopedWorkerOp, type ScopedWorkerOp } from './scoped-worker-peer'

const KEY = 'worktree:repo::api'
const OTHER_KEY = 'worktree:repo::web'
const BRANCH = 'quirky/ws_1/T1-a1'

let root: string
let memberPath: string
let userDataDir: string
let outside: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'peer-guard-')))
  memberPath = join(root, 'member')
  userDataDir = join(root, 'data')
  outside = join(root, 'outside')
  mkdirSync(memberPath)
  mkdirSync(userDataDir)
  mkdirSync(outside)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function setup() {
  const functions = {
    // the real git worktree add is replaced by a directory the manifest can point at
    addTaskWorktree: vi.fn(async (_member: string, worktreePath: string) => {
      mkdirSync(worktreePath, { recursive: true })
    }),
    commitAudited: vi.fn(async () => ({ commit: 'commit_1' })),
    changedPaths: vi.fn(async () => ['src/b.ts']),
    headOf: vi.fn(async () => 'head_1'),
    removeTaskWorktree: vi.fn(async () => undefined),
    runShellCommand: vi.fn(async () => ({
      exitCode: 0,
      timedOut: false,
      spawnError: false,
      output: 'ok'
    }))
  }
  const run = (op: ScopedWorkerOp, args: Record<string, unknown>, workspaceKey = KEY) =>
    executeScopedWorkerOp(
      {
        userDataDir,
        resolveLocalWorkspace: () => ({
          kind: 'git',
          path: memberPath,
          repoId: 'repo',
          branch: 'b'
        }),
        newId: () => 'scratch',
        functions
      },
      { workspaceKey, op, args }
    )
  const fork = (name = 'T1-a1', workspaceKey = KEY) =>
    run('fork', { workstreamId: 'ws_1', name, branch: BRANCH, base: 'green' }, workspaceKey)
  return { functions, run, fork }
}

const manifestFile = () => join(userDataDir, 'workstream-pipelines', 'peer-worktrees.json')
const taskPath = (name = 'T1-a1') =>
  join(userDataDir, 'workstream-pipelines', 'ws_1', 'tasks', name)

describe('scoped worker path symlinks', () => {
  it('refuses a path that leaves the member through a symlink', async () => {
    const { functions, run } = setup()
    symlinkSync(outside, join(memberPath, 'escape'))

    await expect(
      run('run-acceptance', { worktreePath: 'escape/inner', command: 'ls', timeoutSeconds: 5 })
    ).rejects.toMatchObject({ reason: 'path_outside_member' })
    expect(functions.runShellCommand).not.toHaveBeenCalled()
  })

  it('refuses a symlink whose target does not exist', async () => {
    const { functions, run } = setup()
    symlinkSync(join(outside, 'missing'), join(memberPath, 'dangling'))

    await expect(run('head', { worktreePath: 'dangling' })).rejects.toMatchObject({
      reason: 'path_outside_member'
    })
    expect(functions.headOf).not.toHaveBeenCalled()
  })

  it('still accepts a plain path inside the member', async () => {
    const { functions, run } = setup()
    mkdirSync(join(memberPath, 'pkg'))

    await run('head', { worktreePath: 'pkg' })

    expect(functions.headOf).toHaveBeenCalledWith(join(memberPath, 'pkg'))
  })
})

describe('scoped worker worktree ownership', () => {
  it('records a forked worktree so later ops on it succeed', async () => {
    const { functions, run, fork } = setup()

    await fork()

    const manifest = JSON.parse(readFileSync(manifestFile(), 'utf8'))
    expect(manifest[taskPath()]).toMatchObject({ workspaceKey: KEY, branch: BRANCH })
    await run('commit', { worktreePath: taskPath(), message: 'm', expectedTree: 'tree' })
    expect(functions.commitAudited).toHaveBeenCalledWith(taskPath(), 'm', 'tree')
    await run('head', { worktreePath: taskPath() })
    expect(functions.headOf).toHaveBeenCalledWith(taskPath())
  })

  it('refuses a task-root path that was not forked through this peer', async () => {
    const { functions, run } = setup()
    mkdirSync(taskPath('T9-x'), { recursive: true })

    await expect(
      run('commit', { worktreePath: taskPath('T9-x'), message: 'm', expectedTree: 't' })
    ).rejects.toMatchObject({ code: 'invalid_argument', reason: 'worktree_not_owned' })
    await expect(
      run('cleanup', { worktreePath: taskPath('T9-x'), branch: null })
    ).rejects.toMatchObject({ reason: 'worktree_not_owned' })
    expect(functions.commitAudited).not.toHaveBeenCalled()
    expect(functions.removeTaskWorktree).not.toHaveBeenCalled()
  })

  it('refuses a worktree forked for another workspace', async () => {
    const { functions, run, fork } = setup()
    await fork('T1-a1', OTHER_KEY)

    await expect(
      run('changed-paths', { worktreePath: taskPath(), base: 'green' })
    ).rejects.toMatchObject({
      reason: 'worktree_not_owned'
    })
    await expect(
      run('cleanup', { worktreePath: taskPath(), branch: BRANCH })
    ).rejects.toMatchObject({ reason: 'worktree_not_owned' })
    expect(functions.changedPaths).not.toHaveBeenCalled()
    expect(functions.removeTaskWorktree).not.toHaveBeenCalled()
  })

  it('refuses cleanup that names a different branch', async () => {
    const { functions, run, fork } = setup()
    await fork()

    await expect(
      run('cleanup', { worktreePath: taskPath(), branch: 'quirky/ws_2/other' })
    ).rejects.toMatchObject({ reason: 'worktree_not_owned' })
    expect(functions.removeTaskWorktree).not.toHaveBeenCalled()
  })

  it('removes the manifest entry on cleanup', async () => {
    const { functions, run, fork } = setup()
    await fork()
    await fork('T2-b1')

    await run('cleanup', { worktreePath: taskPath(), branch: BRANCH })

    expect(functions.removeTaskWorktree).toHaveBeenCalledWith(memberPath, taskPath(), BRANCH)
    const manifest = JSON.parse(readFileSync(manifestFile(), 'utf8'))
    expect(Object.keys(manifest)).toEqual([taskPath('T2-b1')])
    await expect(run('head', { worktreePath: taskPath() })).rejects.toMatchObject({
      reason: 'worktree_not_owned'
    })
  })

  it('treats a corrupt manifest as empty and recovers on the next fork', async () => {
    const { run, fork } = setup()
    mkdirSync(join(userDataDir, 'workstream-pipelines'), { recursive: true })
    writeFileSync(manifestFile(), '{not json')

    await expect(run('head', { worktreePath: taskPath() })).rejects.toMatchObject({
      reason: 'worktree_not_owned'
    })
    await fork()

    await expect(run('head', { worktreePath: taskPath() })).resolves.toMatchObject({
      head: 'head_1'
    })
  })

  it('refuses a fork whose task directory is a symlink out of the peer', async () => {
    const { functions, fork } = setup()
    mkdirSync(join(userDataDir, 'workstream-pipelines', 'ws_1'), { recursive: true })
    symlinkSync(outside, join(userDataDir, 'workstream-pipelines', 'ws_1', 'tasks'))

    await expect(fork()).rejects.toMatchObject({ reason: 'path_outside_member' })
    expect(functions.addTaskWorktree).not.toHaveBeenCalled()
  })
})
