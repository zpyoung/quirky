import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import {
  desktopSubscribeParams,
  framesOf,
  heldSnapshots,
  outputText,
  resultsOfType,
  snapshotStart,
  startMultiplex,
  waitForResult
} from './terminal-multiplex-test-harness'
import {
  desktopBinaryParams,
  startSubscribe,
  stubSubscribeRuntime
} from './terminal-subscribe-fixture'

type Snapshot = { data: string; cols: number; rows: number; seq?: number }

afterEach(() => {
  vi.useRealTimers()
})

/** A desktop `terminal.subscribe` stream whose initial snapshot is held until released. */
async function subscribeWithHeldSnapshot(connectionId: string) {
  vi.useFakeTimers()
  const held = heldSnapshots<Snapshot>()
  const { runtime, listeners } = stubSubscribeRuntime({ serializeTerminalBuffer: held.serialize })
  const stream = startSubscribe(runtime, desktopBinaryParams, { connectionId })
  await vi.waitFor(() => expect(listeners).toHaveLength(1))
  return {
    ...stream,
    emit: (data: string): void =>
      listeners[0]?.(data, { seq: data.length, rawLength: data.length }),
    release: async (snapshot: Snapshot): Promise<void> => {
      held.pending[0]?.(snapshot)
      await waitForResult(stream.messages, 'subscribed')
      await vi.runOnlyPendingTimersAsync()
    },
    close: async (): Promise<void> => {
      runtime.cleanupSubscription('terminal-1:desktop-1')
      await stream.done
    }
  }
}

describe('terminal multiplex RPC', () => {
  it('keeps layout versions out of the output sequence domain', async () => {
    const harness = startMultiplex({
      getLayout: vi.fn().mockReturnValue({ seq: 675 }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'restored terminal',
        cols: 120,
        rows: 40,
        source: 'renderer'
      })
    })
    harness.subscribe(desktopSubscribeParams())
    await harness.subscribed()

    const [subscribed] = resultsOfType(harness.messages, 'subscribed')
    expect(subscribed.seq).toBe(675)
    const start = snapshotStart(harness.binaryFrames)
    expect(start).toMatchObject({ kind: 'scrollback' })
    expect(start).not.toHaveProperty('seq')

    harness.binaryFrames.splice(0)
    harness.emit('live', { seq: 4, rawLength: 4 })
    await vi.waitFor(() =>
      expect(
        framesOf(harness.binaryFrames, TerminalStreamOpcode.Output).map((frame) => frame.seq)
      ).toContain(4)
    )

    await harness.close()
  })

  it('flushes output buffered during initial multiplex snapshot once', async () => {
    const stream = await subscribeWithHeldSnapshot('conn-buffered-output-on-subscribe')
    stream.emit('starting shell\r\n')
    await stream.release({ data: '', cols: 120, rows: 40 })

    expect(outputText(stream.binaryFrames)).toBe('starting shell\r\n')

    await stream.close()
  })

  it('drops buffered multiplex output already covered by the initial snapshot seq', async () => {
    const stream = await subscribeWithHeldSnapshot('conn-buffered-output-covered-by-snapshot')
    const startupLine = 'starting shell\r\n'
    stream.emit(startupLine)
    await stream.release({ data: startupLine, cols: 120, rows: 40, seq: startupLine.length })

    expect(snapshotStart(stream.binaryFrames)).toMatchObject({ seq: startupLine.length })
    expect(framesOf(stream.binaryFrames, TerminalStreamOpcode.Output)).toHaveLength(0)

    await stream.close()
  })

  it('replays only buffered multiplex output not covered by the initial snapshot seq', async () => {
    const stream = await subscribeWithHeldSnapshot(
      'conn-buffered-output-partially-covered-by-snapshot'
    )
    stream.emit('hello world')
    await stream.release({ data: 'hello', cols: 120, rows: 40, seq: 'hello'.length })

    expect(outputText(stream.binaryFrames)).toBe(' world')

    await stream.close()
  })
})
