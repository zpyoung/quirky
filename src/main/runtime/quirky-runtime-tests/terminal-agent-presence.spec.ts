import { describe, expect, it } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'
import { store, syncSinglePty, TEST_WORKTREE_ID } from '../quirky-runtime-test-fixtures.spec'

describe('terminal agent presence', () => {
  it('finds an idle Claude by a fresh read when p_comm is its version directory', async () => {
    const runtime = new QuirkyRuntimeService(store)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => '2.1.310',
      confirmForegroundProcess: async () => 'claude'
    })
    syncSinglePty(runtime, 'pty-claude', { paneTitle: 'worker' })
    const [terminal] = (await runtime.listTerminals()).terminals

    await expect(runtime.isTerminalRunningAgent(terminal.handle)).resolves.toBe(true)
  })

  it('finds a working agent that only its title shows, except in the panes left out', async () => {
    const runtime = new QuirkyRuntimeService(store)
    syncSinglePty(runtime, 'pty-1', { paneTitle: '⠋ mimo' })
    const [{ tabId, leafId }] = (await runtime.listTerminals()).terminals
    const busy = (exceptPanes?: ReadonlySet<string>): Promise<boolean> =>
      runtime.hasWorkingTerminalAgent(TEST_WORKTREE_ID, exceptPanes)

    expect(await busy()).toBe(true)
    expect(await busy(new Set(['tab-9:leaf-9']))).toBe(true)
    expect(await busy(new Set([`${tabId}:${leafId}`]))).toBe(false)
  })
})
