import { describe, expect, it } from 'vitest'
import { createRaceWorktrees, type RaceWorktreeRuntime } from './loop-race-worktrees'

type Created = Awaited<ReturnType<RaceWorktreeRuntime['createManagedWorktree']>>

const receipt = { requested: 'inherit', hookFound: true, startupPolicy: 'wait-for-setup' } as const
const unapproved = { ...receipt, requested: 'skip', state: 'skipped' } as const
const running = { ...receipt, state: 'running', terminalHandle: 'setup-1' } as const

async function setupOf(created: Omit<Created, 'worktree'>, exitCode: number | null = 0) {
  const worktrees = createRaceWorktrees({
    createManagedWorktree: async () => ({
      worktree: { id: 'repo::w1', path: '/w1', head: 'abc' },
      ...created
    }),
    waitForSetupTerminalCompletion: async (handle) => ({ handle, exitCode }),
    listManagedWorktrees: async () => ({ worktrees: [] }),
    removeManagedWorktree: async () => ({ removing: true })
  })
  const made = await worktrees.create({
    parentWorktreeId: 'repo::home',
    marker: 'm',
    name: 'w1',
    displayName: 'w1',
    commit: 'abc'
  })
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
