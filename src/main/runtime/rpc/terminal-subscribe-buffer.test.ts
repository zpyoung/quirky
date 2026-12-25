import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { TerminalOutputMeta } from './terminal-output-frame-chunks'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '../../../shared/terminal-stream-protocol'
import {
  decodeFrames,
  frameTexts,
  framesOf,
  heldSnapshots,
  outputText,
  pendingPtyWaits,
  resultsOfType,
  resultTypes,
  snapshotStart,
  snapshotText,
  waitForResult
} from './terminal-multiplex-test-harness'
import {
  binaryParams,
  desktopBinaryParams,
  leaseOnlyParams,
  startSubscribe,
  stubSubscribeRuntime
} from './terminal-subscribe-fixture'

const DESKTOP_ID = 'terminal-1:desktop-1'
const PHONE_ID = 'terminal-1:phone-1'
const jsonDesktopParams = { terminal: 'terminal-1', client: { id: 'desktop-1', type: 'desktop' } }

type Snapshot = {
  data: string
  cols: number
  rows: number
  seq?: number
  source?: 'headless' | 'renderer'
  oscLinks?: { row: number; startCol: number; endCol: number; uri: string }[]
  terminalOwner?: 'shell'
  pendingEscapeTailAnsi?: string
}

afterEach(() => {
  vi.useRealTimers()
})

async function expectSettled(done: Promise<void>): Promise<void> {
  const outcome = Promise.race([
    done.then(() => 'settled'),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 0))
  ])
  await vi.advanceTimersByTimeAsync(0)
  expect(await outcome).toBe('settled')
}

/** A desktop binary stream flooded with 400 rows while its initial snapshot is held. */
async function floodDesktopBeforeSnapshot(connectionId: string) {
  vi.useFakeTimers()
  const held = heldSnapshots<Snapshot>()
  const { runtime, listeners } = stubSubscribeRuntime({
    serializeTerminalBuffer: held.serialize,
    getTerminalSize: vi.fn().mockReturnValue({ cols: 120, rows: 40 }),
    updateMobileViewport: vi.fn().mockResolvedValue(false)
  })
  const stream = startSubscribe(runtime, desktopBinaryParams, { connectionId })
  await vi.waitFor(() => expect(listeners).toHaveLength(1))
  let seq = 0
  const flood = (): void => {
    for (let index = 0; index < 400; index += 1) {
      const data = `${String(index).padStart(3, '0')}${'x'.repeat(1021)}`
      seq += data.length
      listeners[0]?.(data, { seq, rawLength: data.length })
    }
  }
  return {
    ...stream,
    flood,
    seq: () => seq,
    serialize: held.serialize,
    /** Settles the discarded snapshot, then the recovery one the overflow forces. */
    recover: async (recovery: Snapshot): Promise<void> => {
      await vi.waitFor(() => expect(held.serialize).toHaveBeenCalled())
      held.pending[0]?.({ data: '', cols: 120, rows: 40, seq: 0, source: 'headless' })
      await vi.waitFor(() => expect(held.serialize).toHaveBeenCalledTimes(2))
      held.pending[1]?.(recovery)
      await waitForResult(stream.messages, 'subscribed')
      await vi.runOnlyPendingTimersAsync()
    },
    close: async (): Promise<void> => {
      runtime.cleanupSubscription(DESKTOP_ID)
      await stream.done
    }
  }
}

describe('terminal subscribe buffering', () => {
  it('settles mobile subscribe waits when the stream signal aborts before PTY spawn', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const { waitForLeafPtyId } = pendingPtyWaits()
    const { runtime } = stubSubscribeRuntime({
      resolveLeafForHandle: vi.fn().mockReturnValue({ ptyId: null }),
      waitForLeafPtyId
    })
    const stream = startSubscribe(runtime, binaryParams, { signal: controller.signal })
    expect(waitForLeafPtyId).toHaveBeenCalled()

    controller.abort()

    await expectSettled(stream.done)
    expect(runtime.readTerminal).not.toHaveBeenCalled()
    // The pending stream was registered, so its release ends it like any other.
    expect(resultTypes(stream.messages)).toEqual(['end'])
  })

  it('captures live queries before awaiting mobile fit and delivers them after the snapshot', async () => {
    let resolveMobileSubscribe: () => void = () => {}
    const { runtime, listeners } = stubSubscribeRuntime({
      handleMobileSubscribe: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveMobileSubscribe = () => resolve(true)
          })
      )
    })
    const stream = startSubscribe(runtime)

    await vi.waitFor(() => expect(runtime.handleMobileSubscribe).toHaveBeenCalled())
    expect(listeners).toHaveLength(1)
    expect(runtime.registerRemoteTerminalViewSubscriber).toHaveBeenCalledWith('pty-1')
    listeners[0]?.('\x1b[6n', { seq: 4, rawLength: 4 })
    resolveMobileSubscribe()

    const queryFrames = (): string[] =>
      frameTexts(stream.binaryFrames, TerminalStreamOpcode.Output).filter(
        (text) => text === '\x1b[6n'
      )
    await vi.waitFor(() => expect(queryFrames()).not.toEqual([]))
    expect(queryFrames()).toHaveLength(1)
    runtime.cleanupSubscription(PHONE_ID)
    await stream.done
  })

  it('marks scrollback-only subscribed previews truncated when the uncursored read is limited', async () => {
    const { runtime } = stubSubscribeRuntime({
      resolveLeafForHandle: vi.fn().mockReturnValue({ ptyId: null }),
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['line 120'],
        truncated: false,
        limited: true
      })
    })
    const stream = startSubscribe(runtime, { terminal: 'terminal-1' })
    await stream.done

    expect(stream.messages.map((msg) => JSON.parse(msg).result)).toEqual([
      { type: 'subscribed', streamId: null, lines: ['line 120'], truncated: true },
      { type: 'end' }
    ])
  })

  it('marks legacy scrollback previews truncated when the uncursored read is limited', async () => {
    const { runtime } = stubSubscribeRuntime({
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['line 120'],
        truncated: false,
        limited: true
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue(null)
    })
    const stream = startSubscribe(runtime, jsonDesktopParams)

    await waitForResult(stream.messages, 'scrollback')
    expect(resultsOfType(stream.messages, 'scrollback')[0]).toMatchObject({
      type: 'scrollback',
      lines: ['line 120'],
      truncated: true
    })
    runtime.cleanupSubscription(DESKTOP_ID)
    await stream.done
  })

  it('does not register legacy JSON listeners after the stream signal aborts during snapshot', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const held = heldSnapshots<Snapshot>()
    const { runtime, registry } = stubSubscribeRuntime({
      serializeTerminalBuffer: held.serialize,
      waitForTerminal: vi.fn()
    })
    const registerOwned = vi.spyOn(runtime, 'registerOwnedSubscriptionCleanup')
    const stream = startSubscribe(runtime, jsonDesktopParams, {
      connectionId: 'conn-legacy-json',
      signal: controller.signal
    })
    await vi.waitFor(() => expect(held.serialize).toHaveBeenCalled())

    controller.abort()
    held.pending[0]?.({ data: '', cols: 80, rows: 24 })

    await expectSettled(stream.done)
    expect(runtime.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(runtime.subscribeToFitOverrideChanges).not.toHaveBeenCalled()
    // Cleanup must exist before snapshot work so an abort cannot orphan a
    // desktop width floor, but the abort must consume it before listeners start.
    expect(registerOwned).toHaveBeenCalledWith(
      DESKTOP_ID,
      expect.any(Function),
      'conn-legacy-json',
      'req-1'
    )
    expect(registry.peekCleanup(DESKTOP_ID)).toBeUndefined()
    expect(runtime.waitForTerminal).not.toHaveBeenCalled()
    // The consumed cleanup emits the terminating frame; no snapshot/data may leak past it.
    expect(resultTypes(stream.messages)).toEqual(['end'])
  })

  it('keeps a limited retained-tail fallback usable for binary first paint', async () => {
    const { runtime } = stubSubscribeRuntime({
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['line 120'],
        truncated: false,
        limited: true
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue(null),
      updateMobileViewport: vi.fn().mockResolvedValue(false)
    })
    const stream = startSubscribe(runtime, desktopBinaryParams)

    await waitForResult(stream.messages, 'subscribed')
    expect(resultsOfType(stream.messages, 'subscribed')[0]).toMatchObject({
      type: 'subscribed',
      lines: ['line 120'],
      truncated: false
    })
    expect(snapshotStart(stream.binaryFrames)).toMatchObject({ truncated: false })
    runtime.cleanupSubscription(DESKTOP_ID)
    await stream.done
  })

  it('does not mark binary snapshot frames truncated from an overflowed read when serialized data is available', async () => {
    const { runtime } = stubSubscribeRuntime({
      readTerminal: vi.fn().mockResolvedValue({
        tail: ['line 120'],
        truncated: true,
        limited: true
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue({
        data: 'serialized snapshot\r\n',
        cols: 100,
        rows: 30
      }),
      updateMobileViewport: vi.fn().mockResolvedValue(false)
    })
    const stream = startSubscribe(runtime, desktopBinaryParams)

    await waitForResult(stream.messages, 'subscribed')
    expect(snapshotStart(stream.binaryFrames)).toMatchObject({
      cols: 100,
      rows: 30,
      truncated: false,
      truncatedByByteBudget: false
    })
    runtime.cleanupSubscription(DESKTOP_ID)
    await stream.done
  })

  it('recovers binary output overflow queued while the initial snapshot is serializing', async () => {
    const stream = await floodDesktopBeforeSnapshot('conn-buffered')
    const shiftSpy = vi.spyOn(Array.prototype, 'shift')
    stream.flood()
    const shiftCallCount = shiftSpy.mock.calls.length
    shiftSpy.mockRestore()

    await stream.recover({
      data: 'recovered after overflow\r\n',
      cols: 120,
      rows: 40,
      seq: stream.seq(),
      source: 'headless'
    })

    const decodedStarts = framesOf(stream.binaryFrames, TerminalStreamOpcode.SnapshotStart).map(
      (frame) => decodeTerminalStreamJson(frame.payload)
    )
    // Why one snapshot: overflow during the initial serialize is recovered
    // INLINE (drop pending, re-read, re-serialize) before anything is sent,
    // so the client's first scrollback snapshot is already current. The
    // 'resized'/pending-output-overflow follow-up path remains only for
    // overflow that begins after the initial snapshot went out.
    expect(decodedStarts).toEqual([
      expect.objectContaining({ kind: 'scrollback', seq: stream.seq() })
    ])
    const output = outputText(stream.binaryFrames)
    expect(output.length).toBeLessThanOrEqual(256 * 1024)
    expect(output).not.toContain('000')
    expect(output).not.toContain('399')
    expect(snapshotText(stream.binaryFrames)).toContain('recovered after overflow')
    expect(shiftCallCount).toBe(0)
    await stream.close()
  })

  it('drops stale mobile resize re-stream completions for legacy binary streams', async () => {
    let resizeListener:
      | ((event: {
          cols: number
          rows: number
          displayMode: string
          reason: string
          seq: number
        }) => void)
      | undefined
    const held = heldSnapshots<Snapshot>()
    held.serialize.mockResolvedValueOnce({ data: 'initial', cols: 80, rows: 24 })
    const { runtime } = stubSubscribeRuntime({
      serializeTerminalBuffer: held.serialize,
      handleMobileSubscribe: vi.fn().mockResolvedValue(undefined),
      subscribeToTerminalResize: vi.fn(
        (_: string, listener: NonNullable<typeof resizeListener>) => {
          resizeListener = listener
          return vi.fn()
        }
      ),
      updateMobileViewport: vi.fn().mockResolvedValue({ updated: true, applied: true })
    })
    const stream = startSubscribe(runtime, binaryParams, { connectionId: 'conn-stale-resize' })
    await vi.waitFor(() => expect(resizeListener).toBeDefined())
    stream.binaryFrames.splice(0)

    resizeListener?.({ cols: 90, rows: 24, displayMode: 'auto', reason: 'apply-layout', seq: 2 })
    resizeListener?.({ cols: 100, rows: 24, displayMode: 'auto', reason: 'apply-layout', seq: 3 })

    await vi.waitFor(() => expect(held.pending).toHaveLength(2))
    const newerOscLinks = [{ row: 0, startCol: 4, endCol: 9, uri: 'https://example.com' }]
    held.pending[1]?.({
      data: 'newer',
      cols: 100,
      rows: 24,
      oscLinks: newerOscLinks,
      terminalOwner: 'shell'
    })
    await vi.waitFor(() => expect(snapshotText(stream.binaryFrames)).toBe('newer'))
    held.pending[0]?.({ data: 'older', cols: 90, rows: 24 })
    await Promise.resolve()
    await Promise.resolve()

    expect(frameTexts(stream.binaryFrames, TerminalStreamOpcode.SnapshotChunk)).toEqual(['newer'])
    const start = snapshotStart(stream.binaryFrames)
    expect(start).toMatchObject({ kind: 'resized', oscLinks: newerOscLinks })
    expect(start).not.toHaveProperty('terminalOwner')
    runtime.cleanupSubscription(PHONE_ID)
    await stream.done
  })

  it('applies inline overflow recovery when the snapshot has no output seq', async () => {
    const stream = await floodDesktopBeforeSnapshot('conn-buffered-no-seq')
    stream.flood()

    // Why applying is safe without a seq here: inline recovery serialized
    // AFTER dropping the overflowed pending queue, so the snapshot covers
    // those chunks by construction — no seq-based trimming is needed.
    await stream.recover({
      data: 'renderer fallback snapshot\r\n',
      cols: 120,
      rows: 40,
      source: 'renderer'
    })

    // Why: layout versions and output offsets are different sequence domains.
    const snapshotInfo = snapshotStart(stream.binaryFrames)
    expect(snapshotInfo).toMatchObject({ kind: 'scrollback' })
    expect(snapshotInfo).not.toHaveProperty('seq')
    expect(snapshotText(stream.binaryFrames)).toContain('renderer fallback snapshot')
    // Why empty: the overflowed pending queue was dropped before the
    // covering snapshot was serialized; nothing needs replay.
    expect(outputText(stream.binaryFrames)).toBe('')
    await stream.close()
  })
})

describe('phone snapshot that ends inside an escape sequence', () => {
  const colorPrefix = '\x1b[38;5;'

  it.each([
    {
      name: 'completes the split sequence from the next chunk',
      chunks: [`red ${colorPrefix}`, '196mtext'],
      snapshot: { data: 'red ', seq: 11, pendingEscapeTailAnsi: colorPrefix },
      expected: `${colorPrefix}196mtext`
    },
    {
      name: 'delivers a split query once, after the queries the snapshot covers',
      chunks: ['ok\x1b[c\x1b[6', 'n$ '],
      snapshot: { data: 'ok', seq: 8, pendingEscapeTailAnsi: '\x1b[6' },
      expected: '\x1b[c\x1b[6n$ '
    },
    {
      name: 'completes the split sequence from output the host rewrote',
      chunks: ['vim\x1b]133;D;13', '7\x07'],
      hostReset: '\x1b[?1049l\x1b[?25h',
      snapshot: { data: 'vim', seq: 13, pendingEscapeTailAnsi: '\x1b]133;D;13' },
      expected: '\x1b]133;D;137\x07\x1b[?1049l\x1b[?25h'
    },
    {
      name: 'adds no prefix when a snapshot without a seq replays the buffer in full',
      chunks: [`red ${colorPrefix}`, '196mtext'],
      snapshot: { data: 'red ', pendingEscapeTailAnsi: colorPrefix },
      expected: `red ${colorPrefix}196mtext`
    }
  ])('$name', async ({ chunks, hostReset, snapshot, expected }) => {
    vi.useFakeTimers()
    const held = heldSnapshots<Snapshot>()
    const { runtime, listeners } = stubSubscribeRuntime({ serializeTerminalBuffer: held.serialize })
    const stream = startSubscribe(runtime)
    await vi.waitFor(() => expect(held.serialize).toHaveBeenCalled())
    let seq = 0
    for (const [index, data] of chunks.entries()) {
      seq += data.length
      const reset = index === chunks.length - 1 ? hostReset : undefined
      listeners[0]?.(data + (reset ?? ''), {
        seq,
        rawLength: data.length,
        transformed: reset !== undefined
      })
    }
    held.pending[0]?.({ cols: 80, rows: 24, ...snapshot })
    await waitForResult(stream.messages, 'subscribed')
    runtime.cleanupSubscription(PHONE_ID)
    await stream.done

    expect(snapshotText(stream.binaryFrames)).toBe(snapshot.data)
    expect(outputText(stream.binaryFrames)).toBe(expected)
  })

  it.each([
    { state: 'current', outputSequence: 11, expected: `${colorPrefix}196mtext` },
    { state: 'stale', outputSequence: 12, expected: '196mtext' }
  ])(
    'after a width change, sends the prefix only with a current snapshot: $state',
    async ({ outputSequence, expected }) => {
      let resize: ((event: Record<string, unknown>) => void) | undefined
      const { runtime, listeners } = stubSubscribeRuntime({
        serializeTerminalBuffer: vi
          .fn()
          .mockResolvedValueOnce({ data: 'initial', cols: 80, rows: 24, seq: 0 })
          .mockResolvedValue({
            data: 'red ',
            cols: 90,
            rows: 24,
            seq: 11,
            pendingEscapeTailAnsi: colorPrefix
          }),
        getPtyOutputSequence: vi.fn(() => outputSequence),
        subscribeToTerminalResize: vi.fn((_ptyId: string, listener: typeof resize) => {
          resize = listener
          return vi.fn()
        })
      })
      const stream = startSubscribe(runtime)
      await vi.waitFor(() => expect(resize).toBeDefined())
      stream.binaryFrames.splice(0)

      resize?.({ cols: 90, rows: 24, displayMode: 'auto', reason: 'apply-layout' })
      await vi.waitFor(() => expect(snapshotText(stream.binaryFrames)).toBe('red '))
      listeners[0]?.('196mtext', { seq: outputSequence + 8, rawLength: 8 })
      runtime.cleanupSubscription(PHONE_ID)
      await stream.done

      expect(outputText(stream.binaryFrames)).toBe(expected)
    }
  )
})

describe('subscribe residual metadata', () => {
  it.each([
    { viewer: 'phone', transformedRawLength: undefined },
    { viewer: 'phone', transformedRawLength: 5 },
    { viewer: 'phone', transformedRawLength: 12 },
    { viewer: 'desktop', transformedRawLength: 12 }
  ])(
    'strips a snapshot-boundary query and sends a $viewer transformed output of rawLength $transformedRawLength',
    async ({ viewer, transformedRawLength }) => {
      vi.useFakeTimers()
      const controller = new AbortController()
      try {
        let emitOutput: ((data: string, meta?: TerminalOutputMeta) => void) | undefined
        let releaseSnapshot: (() => void) | undefined
        const { runtime } = stubSubscribeRuntime({
          subscribeToTerminalData: (
            _ptyId: string,
            listener: (data: string, meta?: TerminalOutputMeta) => void
          ) => {
            emitOutput = listener
            return vi.fn()
          },
          serializeTerminalBuffer: vi.fn(async () => {
            await new Promise<void>((resolve) => {
              releaseSnapshot = resolve
            })
            // The snapshot ends inside the cursor-position query in the buffered output.
            return { data: 'before', cols: 40, rows: 24, seq: 8 }
          }),
          getTerminalSize: vi.fn().mockReturnValue({ cols: 40, rows: 24 })
        })
        const stream = startSubscribe(
          runtime,
          viewer === 'phone' ? binaryParams : desktopBinaryParams,
          { connectionId: `${viewer}-connection`, signal: controller.signal }
        )
        await vi.runOnlyPendingTimersAsync()
        expect(releaseSnapshot).toBeTypeOf('function')
        emitOutput?.('before\x1b[6nafter', { seq: 15, rawLength: 15 })
        if (transformedRawLength !== undefined) {
          emitOutput?.('PAINT', {
            seq: 15 + transformedRawLength,
            rawLength: transformedRawLength,
            transformed: true,
            cwd: '/workspace'
          })
        }
        releaseSnapshot?.()
        await vi.runOnlyPendingTimersAsync()

        const frames = decodeFrames(stream.binaryFrames)
        const output = frames.filter(
          (frame) =>
            frame.opcode === TerminalStreamOpcode.Output ||
            frame.opcode === TerminalStreamOpcode.OutputSpan
        )
        expect(
          output.map((frame) => ({
            opcode: frame.opcode,
            seq: frame.seq,
            payload:
              frame.opcode === TerminalStreamOpcode.Output
                ? decodeTerminalStreamText(frame.payload)
                : decodeTerminalStreamJson(frame.payload)
          }))
        ).toEqual([
          { opcode: TerminalStreamOpcode.Output, seq: 15, payload: '\x1b[6nafter' },
          ...(transformedRawLength === undefined
            ? []
            : [
                {
                  seq: 15 + transformedRawLength,
                  // Installed phones cannot decode OutputSpan.
                  ...(viewer === 'phone'
                    ? { opcode: TerminalStreamOpcode.Output, payload: 'PAINT' }
                    : {
                        opcode: TerminalStreamOpcode.OutputSpan,
                        payload: {
                          data: 'PAINT',
                          rawLength: transformedRawLength,
                          transformed: true
                        }
                      })
                }
              ])
        ])
        if (transformedRawLength !== undefined) {
          expect(
            framesOf(stream.binaryFrames, TerminalStreamOpcode.Metadata).map((frame) =>
              decodeTerminalStreamJson(frame.payload)
            )
          ).toEqual([{ cwd: '/workspace' }])
        }
        controller.abort()
        await stream.done
      } finally {
        controller.abort()
      }
    }
  )
})

describe('terminal.subscribe terminal use', () => {
  async function noteFor(client: { id: string; type: 'mobile' | 'desktop' }, binary: boolean) {
    const noteTerminalUse = vi.fn()
    const { runtime } = stubSubscribeRuntime({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach hook reads only terminalUse.noteTerminalUse.
      sidebarFacts: {
        terminalUse: { noteTerminalUse }
      } as unknown as QuirkyRuntimeService['sidebarFacts']
    })
    const controller = new AbortController()
    const stream = startSubscribe(
      runtime,
      {
        terminal: 'terminal-1',
        client,
        ...(binary ? { capabilities: { terminalBinaryStream: 1 } } : {})
      },
      { connectionId: `conn-${client.id}`, signal: controller.signal }
    )
    await vi.waitFor(() => expect(runtime.resolveLeafForHandle).toHaveBeenCalled())
    controller.abort()
    await stream.done.catch(() => {})
    return noteTerminalUse
  }

  it('a phone opening a terminal records use of its workspace', async () => {
    const note = await noteFor({ id: 'phone-1', type: 'mobile' }, true)
    expect(note).toHaveBeenCalledWith('pty-1', expect.any(Number))
  })

  it('a desktop subscriber does not', async () => {
    const note = await noteFor({ id: 'desktop-1', type: 'desktop' }, false)
    expect(note).not.toHaveBeenCalled()
  })
})

describe('terminal lease-only subscription', () => {
  it('keeps mobile input ownership without viewport resize or output delivery', async () => {
    const unsubscribeExit = vi.fn()
    const { runtime } = stubSubscribeRuntime({ subscribeToPtyExit: vi.fn(() => unsubscribeExit) })
    const stream = startSubscribe(runtime, {
      ...leaseOnlyParams,
      viewport: { cols: 40, rows: 20 }
    })

    await waitForResult(stream.messages, 'subscribed')

    expect(runtime.handleMobileSubscribe).toHaveBeenCalledWith('pty-1', 'phone-1', undefined)
    expect(runtime.subscribeToTerminalData).not.toHaveBeenCalled()
    expect(runtime.registerRemoteTerminalViewSubscriber).not.toHaveBeenCalled()
    expect(runtime.readTerminal).not.toHaveBeenCalled()
    expect(runtime.serializeTerminalBuffer).not.toHaveBeenCalled()
    expect(runtime.subscribeToTerminalResize).not.toHaveBeenCalled()
    expect(runtime.subscribeToFitOverrideChanges).not.toHaveBeenCalled()

    runtime.cleanupSubscription(PHONE_ID)
    await stream.done
    expect(unsubscribeExit).toHaveBeenCalledOnce()
    expect(runtime.handleMobileUnsubscribe).toHaveBeenCalledWith('pty-1', 'phone-1')
  })
})
