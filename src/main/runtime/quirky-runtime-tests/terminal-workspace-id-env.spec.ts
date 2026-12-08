import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'
import { TEST_WORKTREE_ID, spawnedPtyEnv, store } from '../quirky-runtime-test-fixtures.spec'

function makeRuntime(): { runtime: QuirkyRuntimeService; spawn: ReturnType<typeof vi.fn> } {
  const spawn = vi.fn().mockResolvedValue({ id: 'pty-workspace-id' })
  const runtime = new QuirkyRuntimeService(store)
  runtime.setPtyController({
    spawn,
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  return { runtime, spawn }
}

// the window stamps QUIRKY_WORKSPACE_ID on every pane and agent wrappers forward it, so a
// terminal main creates (phone, CLI, or a remote server's own create) must carry the same value
describe('QuirkyRuntimeService terminal QUIRKY_WORKSPACE_ID', () => {
  it('stamps the worktree id on a git worktree terminal, as the window does', async () => {
    const { runtime, spawn } = makeRuntime()

    await runtime.createTerminal(`id:${TEST_WORKTREE_ID}`, { title: 'phone shell' })

    const env = spawnedPtyEnv(spawn.mock.calls[0]?.[0])
    expect(env.QUIRKY_WORKSPACE_ID).toBe(TEST_WORKTREE_ID)
    expect(env.QUIRKY_WORKSPACE_ID).toBe(env.QUIRKY_WORKTREE_ID)
  })

  it('replaces a client-sent value with the host workspace id', async () => {
    const { runtime, spawn } = makeRuntime()

    await runtime.createTerminal(`id:${TEST_WORKTREE_ID}`, {
      env: { QUIRKY_WORKSPACE_ID: 'stale-client-id' }
    })

    expect(spawnedPtyEnv(spawn.mock.calls[0]?.[0]).QUIRKY_WORKSPACE_ID).toBe(TEST_WORKTREE_ID)
  })
})
