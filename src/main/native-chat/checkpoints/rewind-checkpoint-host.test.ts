import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionRewindCheckpoints } from './rewind-checkpoint-host'
import { workspaceRestoreFence } from './workspace-restore-fence'

function hostWithoutRewind() {
  const readHost = () => ({
    deps: {
      store: {
        getRecord: () => ({
          provider: 'pi',
          location: { workspaceId: 'w1' },
          launchDirectory: '/repo'
        })
      },
      agents: { registration: () => ({ definition: { capabilities: { rewind: false } } }) },
      journalDatabase: { readOnly: false, isClosed: false },
      logger: { warn: vi.fn() }
    }
  })
  return createStructuredAgentSessionRewindCheckpoints(
    // SAFETY: a send without a snapshot reads only the members faked above.
    readHost as unknown as Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0]
  )
}

describe('a send of a chat that keeps no checkpoints', () => {
  const restoring = Promise.withResolvers<void>()

  afterEach(() => restoring.resolve())

  it('waits for a restore that something other than a chat runs in its workspace', async () => {
    const started = Promise.withResolvers<void>()
    let restored = false
    void workspaceRestoreFence.runRestore(
      '/repo',
      async () => {
        started.resolve()
        await restoring.promise
        restored = true
      },
      { workspaceId: 'w1' }
    )
    await started.promise

    const sending = hostWithoutRewind()
      .captureTurnBaseline('chat', 'message')
      .then((release) => {
        release()
        return restored
      })
    setTimeout(() => restoring.resolve(), 20)

    expect(await sending).toBe(true)
  })
})
