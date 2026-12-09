import { describe, expect, it } from 'vitest'
import { QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'
import { store, syncSinglePty } from '../quirky-runtime-test-fixtures.spec'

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
})
