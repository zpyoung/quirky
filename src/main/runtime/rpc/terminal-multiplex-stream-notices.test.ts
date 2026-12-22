import './unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeTerminalWait } from '../../../shared/runtime-types'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import { publishPtyEndpointLoss } from '../terminal/pty-endpoint-loss-signal'
import {
  WRITE_UNAVAILABLE_OPCODE,
  deferred,
  desktopSubscribeParams,
  openDesktopPane,
  resultsOfType,
  startMultiplex
} from './terminal-multiplex-test-harness'

describe('terminal multiplex end verdict', () => {
  const exit = { handle: 'terminal-1', condition: 'exit', satisfied: true } as const

  it.each([
    {
      name: 'reports exited only when the owning runtime completes the exit waiter',
      settle: (wait: ReturnType<typeof deferred<RuntimeTerminalWait>>) =>
        wait.resolve({ ...exit, status: 'exited', exitCode: 0 }),
      verdict: 'exited'
    },
    {
      name: 'reports unverifiable when the runtime cannot observe the exit waiter',
      settle: (wait: ReturnType<typeof deferred<RuntimeTerminalWait>>) =>
        wait.reject(new Error('stale terminal handle')),
      verdict: 'unverifiable'
    },
    {
      name: 'reports unverifiable when a disconnected PTY resolves with unknown liveness',
      settle: (wait: ReturnType<typeof deferred<RuntimeTerminalWait>>) =>
        wait.resolve({ ...exit, status: 'unknown', exitCode: null }),
      verdict: 'unverifiable'
    }
  ])('$name', async ({ settle, verdict }) => {
    const wait = deferred<RuntimeTerminalWait>()
    const harness = startMultiplex({ waitForTerminal: vi.fn(() => wait.promise) })
    await harness.ready()
    harness.subscribe(desktopSubscribeParams())
    await vi.waitFor(() => expect(harness.runtime.waitForTerminal).toHaveBeenCalled())

    settle(wait)

    await vi.waitFor(() =>
      expect(resultsOfType(harness.messages, 'end')).toContainEqual({
        type: 'end',
        streamId: 7,
        verdict
      })
    )
    await harness.close()
  })
})

describe('terminal multiplex daemon endpoint loss notice', () => {
  const capable = { ackOutput: 1, writeUnavailable: 1, endpointLossNotice: 1 } as const
  const sawWriteUnavailable = (frames: Uint8Array[]): boolean =>
    frames.some((frame) => frame[2] === WRITE_UNAVAILABLE_OPCODE)

  it.each([
    {
      name: 'tells a pane its daemon endpoint dropped before it types anything',
      capabilities: capable,
      lost: 'pty-1',
      // Why revert-sensitive: without the push the pane only learns of the death when its next
      // keystroke is refused, which is what left panes frozen and ate that keystroke.
      notified: true
    },
    {
      name: 'ignores endpoint loss on other PTYs',
      capabilities: capable,
      lost: 'pty-other',
      notified: false
    },
    {
      name: 'keeps the unprompted frame from a client that reads it as refused input',
      capabilities: { ackOutput: 1, writeUnavailable: 1 } as const,
      lost: 'pty-1',
      notified: false
    }
  ])('$name', async ({ capabilities, lost, notified }) => {
    const harness = await openDesktopPane({}, capabilities)

    publishPtyEndpointLoss(lost)

    expect(sawWriteUnavailable(harness.binaryFrames)).toBe(notified)
    await harness.close()
  })

  it('stops notifying once the stream unsubscribes', async () => {
    const harness = await openDesktopPane({}, capable)
    harness.send(7, TerminalStreamOpcode.Unsubscribe)
    await vi.waitFor(() => expect(harness.handlers.has(7)).toBe(false))
    harness.binaryFrames.splice(0)

    publishPtyEndpointLoss('pty-1')

    expect(sawWriteUnavailable(harness.binaryFrames)).toBe(false)
    await harness.close()
  })
})
