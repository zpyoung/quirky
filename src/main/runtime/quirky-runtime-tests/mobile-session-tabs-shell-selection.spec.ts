import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'
import { TEST_REPO_ID, TEST_WORKTREE_ID, store } from '../quirky-runtime-test-fixtures.spec'

function makeHeadlessRuntime(runtimeStore: typeof store = store) {
  const spawn = vi.fn().mockResolvedValue({ id: 'pty-shell-pick' })
  const runtime = new QuirkyRuntimeService(runtimeStore)
  runtime.setPtyController({
    spawn,
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  runtime.syncWindowGraph(0, { tabs: [], leaves: [] })
  return { runtime, spawn }
}

describe('QuirkyRuntimeService session-tab shell selection', () => {
  it('refuses a Windows shell pick before any terminal exists', async () => {
    const { runtime, spawn } = makeHeadlessRuntime()

    await expect(
      runtime.createMobileSessionTerminal(`id:${TEST_WORKTREE_ID}`, { shellOverride: 'cmd.exe' })
    ).rejects.toThrow(/names a Windows shell/)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('refuses a shell pick for a workspace that runs over SSH', async () => {
    const remoteRepo = { ...store.getRepo(TEST_REPO_ID)!, connectionId: 'ssh-1' }
    const { runtime, spawn } = makeHeadlessRuntime({
      ...store,
      getRepos: () => [remoteRepo],
      getRepo: (id: string) => (id === TEST_REPO_ID ? remoteRepo : undefined)
    })

    await expect(
      runtime.createMobileSessionTerminal(`id:${TEST_WORKTREE_ID}`, { shellOverride: 'cmd.exe' })
    ).rejects.toThrow(/over SSH/)
    expect(spawn).not.toHaveBeenCalled()
  })
})
