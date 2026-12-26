import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultRepoHookSettings } from '../../shared/constants'
import { addWorktree } from '../git/worktree-add'
import { hasLocalWorktreeBaseRef } from '../git/worktree-base-ref-probe'
import { removeCheckpointDirectories, temporaryDirectory } from './loop-checkpoint.test-support'
import { commitOf } from './loop-race-tree'
import { createRaceWorktrees, setupPolicyIn, type RaceWorktreeRuntime } from './loop-race-worktrees'

afterEach(removeCheckpointDirectories)

type Created = Awaited<ReturnType<RaceWorktreeRuntime['createManagedWorktree']>>

const receipt = { requested: 'inherit', hookFound: true, startupPolicy: 'wait-for-setup' } as const
const unapproved = { ...receipt, requested: 'skip', state: 'skipped' } as const
const running = { ...receipt, state: 'running', terminalHandle: 'setup-1' } as const

const REQUEST = {
  parentWorktreeId: 'repo::/home',
  marker: 'quirky-race:1:2',
  name: 'w1',
  displayName: 'w1',
  commit: 'abc'
}

function runtimeOf(
  created: Omit<Created, 'worktree'> = {},
  exitCode: number | null = 0
): RaceWorktreeRuntime {
  return {
    createManagedWorktree: async () => ({
      worktree: { id: 'repo::/w1', path: '/w1', head: 'abc' },
      ...created
    }),
    waitForSetupTerminalCompletion: async (handle) => ({ handle, exitCode }),
    listManagedWorktrees: async () => ({ worktrees: [] }),
    removeManagedWorktree: async () => ({ removing: true }),
    forceDeletePreservedBranch: async () => ({ deleted: true })
  }
}

async function setupOf(created: Omit<Created, 'worktree'>, exitCode: number | null = 0) {
  const made = await createRaceWorktrees(runtimeOf(created, exitCode)).create(REQUEST)
  expect(made.head).toBe('abc')
  return made.awaitSetup(new AbortController().signal)
}

describe('setup in a worktree of a race', () => {
  it('counts only a script that was followed to a clean end, or that the repository leaves out', async () => {
    expect(await setupOf({ setupReceipt: running })).toEqual({ ready: 'ran' })
    // the host warns here too, because nobody asked for the setup by name
    const warning = 'quirky.yaml setup hook skipped for /w1; pass --setup run to run it.'
    expect(await setupOf({ setupReceipt: { ...receipt, state: 'skipped' }, warning })).toEqual({
      ready: 'off'
    })
    expect(await setupOf({ setupReceipt: { ...receipt, state: 'not_configured' } })).toEqual({
      ready: 'none'
    })
  })

  it.each([
    ['ended with an error', { setupReceipt: running }, 2],
    ['ended without an exit code', { setupReceipt: running }, null],
    ['has no terminal to follow', { setupReceipt: { ...receipt, state: 'running' } }, 0],
    ['could not start', { setupReceipt: { ...receipt, state: 'spawn_failed' } }, 0],
    ['was not approved', { setupReceipt: unapproved, warning: 'Setup did not run' }, 0]
  ] as const)('refuses a copy whose setup %s', async (_name, created, exitCode) => {
    expect(await setupOf(created, exitCode)).toEqual({ failed: expect.any(String) })
  })
})

describe('a worktree of a race on this host', () => {
  it('starts from saved files that no branch holds', async () => {
    const root = temporaryDirectory('repository')
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-q', '--allow-empty', '-m', 'one')
    const commit = await commitOf(root, git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'HEAD'))
    expect(git('for-each-ref', '--points-at', commit)).toBe('')

    expect(await hasLocalWorktreeBaseRef(root, commit)).toBe(true)
    const path = join(temporaryDirectory('worktrees'), 'w1')
    await addWorktree(root, path, 'w1', commit)
    expect(git('rev-parse', 'w1')).toBe(commit)
  })

  it('opens no tab beside its setup, and says what it is for', async () => {
    const runtime = runtimeOf()
    const create = vi.spyOn(runtime, 'createManagedWorktree')
    await createRaceWorktrees(runtime).create(REQUEST)
    const [request] = create.mock.calls[0] ?? []
    expect(request).toMatchObject({
      opensNoTabs: true,
      copiesLinkedPaths: true,
      activate: false,
      lineage: { parentWorktree: 'id:repo::/home' }
    })
    expect(request?.comment).toMatch(/^Quirky made this .+\nquirky-race:1:2$/)

    const listed = async (comment = '') => {
      runtime.listManagedWorktrees = async () => ({
        worktrees: [{ id: 'repo::/w1', path: '/w1', comment }]
      })
      return (await createRaceWorktrees(runtime).list('repo::/home'))[0]?.marker
    }
    expect(await listed(request?.comment)).toBe('quirky-race:1:2')
    expect(await listed(`${request?.comment}\nKeep this.`)).toBe('')
  })

  it.each([
    ['its own', 'someone/w1', 1],
    ["somebody else's", 'feature', 0]
  ])('deletes %s branch with the worktree: %s', async (_name, branchName, times) => {
    const runtime = runtimeOf()
    runtime.removeManagedWorktree = async () => ({ preservedBranch: { branchName, head: 'def' } })
    const deleted = vi.spyOn(runtime, 'forceDeletePreservedBranch')
    const { remove } = createRaceWorktrees(runtime)
    expect(await remove('repo::/worktrees/w1', async () => undefined)).toBe('removed')
    expect(deleted).toHaveBeenCalledTimes(times)
  })

  it("follows the repository's own choice about setup, and guesses none", () => {
    const repo = { id: 'repo', path: '/', displayName: 'r', badgeColor: '#000', addedAt: 1 }
    const asking = { ...getDefaultRepoHookSettings(), setupRunPolicy: 'ask' as const }
    expect(setupPolicyIn({ getRepo: () => repo }, 'repo::/home')).toBe('run-by-default')
    const getRepo = (id: string) => (id === 'repo' ? { ...repo, hookSettings: asking } : undefined)
    expect(setupPolicyIn({ getRepo }, 'repo::/home')).toBe('ask')
    expect(setupPolicyIn({ getRepo }, 'folder:f1')).toBeNull()
  })
})
