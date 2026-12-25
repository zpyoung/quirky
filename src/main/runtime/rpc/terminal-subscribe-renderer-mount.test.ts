import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../shared/terminal-stream-protocol'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { frameTexts, outputText, snapshotText } from './terminal-multiplex-test-harness'
import { binaryParams, startSubscribe, stubSubscribeRuntime } from './terminal-subscribe-fixture'

type MountWait = QuirkyRuntimeService['waitForRendererTerminalSerializer']

const SUBSCRIPTION_ID = 'terminal-1:phone-1'
const screen = (data: string, seq?: number) => ({ data, cols: 80, rows: 24, seq })

/** A settle that never arrives; the mount wait ends only when the subscription aborts it. */
const neverSettles: MountWait = (_ptyId, _after, _timeout, signal) =>
  new Promise<boolean>((resolve) => {
    signal?.addEventListener('abort', () => resolve(false), { once: true })
  })

afterEach(() => {
  vi.useRealTimers()
})

/** A phone subscribing to a pty whose headless model is missing until the desktop mounts it. */
function startUnmounted(overrides: Record<string, unknown> = {}) {
  const { runtime, listeners } = stubSubscribeRuntime({
    hasHeadlessTerminalState: vi.fn(() => false),
    requestRendererTerminalTabMount: vi.fn(() => true),
    getRendererTerminalSerializerGenerationForHandle: vi.fn(() => 1),
    getRendererTerminalSerializerGeneration: vi.fn(() => 1),
    getPtyOutputSequence: vi.fn(() => 0),
    replaceHeadlessTerminalFromRendererSnapshotForRecovery: vi.fn(),
    serializeRendererTerminalBuffer: vi.fn().mockResolvedValue(null),
    serializeTerminalBuffer: vi.fn().mockResolvedValue(null),
    ...overrides
  })
  const stream = startSubscribe(runtime, binaryParams)
  return {
    runtime,
    listeners,
    snapshotText: (): string => snapshotText(stream.binaryFrames),
    outputText: (): string => outputText(stream.binaryFrames),
    frames: stream.binaryFrames,
    close: async (): Promise<void> => {
      runtime.cleanupSubscription(SUBSCRIPTION_ID)
      await stream.done
    }
  }
}

describe('terminal subscribe mount replay', () => {
  it('includes the restored idle screen when a missing model is background-mounted', async () => {
    let mounted = false
    const stream = startUnmounted({
      hasHeadlessTerminalState: vi.fn(() => mounted),
      getRendererTerminalSerializerGenerationForHandle: vi.fn(() => 3),
      getRendererTerminalSerializerGeneration: vi.fn(() => 3),
      getPtyOutputSequence: vi.fn(() => (mounted ? 4 : 0)),
      waitForRendererTerminalSerializer: vi.fn(async (_ptyId, afterGeneration) => {
        expect(afterGeneration).toBe(3)
        mounted = true
        return true
      }),
      serializeTerminalBuffer: vi.fn(async () =>
        mounted ? screen('idle prompt $ ', 4) : screen('', 1)
      ),
      serializeRendererTerminalBuffer: vi.fn(async () =>
        mounted ? screen('idle prompt $ ', 4) : null
      )
    })

    await vi.waitFor(() =>
      expect(stream.runtime.requestRendererTerminalTabMount).toHaveBeenCalled()
    )
    await vi.waitFor(() => expect(stream.snapshotText()).toContain('idle prompt $ '))
    await stream.close()
  })

  it('prefers restored history when phone-fit creates suffix-only headless state', async () => {
    let generation = 1
    let headlessPresent = false
    let serializeCalls = 0
    const stream = startUnmounted({
      hasHeadlessTerminalState: vi.fn(() => headlessPresent),
      getRendererTerminalSerializerGenerationForHandle: vi.fn(() => generation),
      getRendererTerminalSerializerGeneration: vi.fn(() => generation),
      waitForRendererTerminalSerializer: vi.fn(async (_ptyId, afterGeneration) => {
        return generation > afterGeneration
      }),
      // The phone fit's redraw creates suffix-only headless state.
      handleMobileSubscribe: vi.fn(async () => {
        headlessPresent = true
        return true
      }),
      serializeTerminalBuffer: vi.fn(async () => {
        serializeCalls += 1
        return serializeCalls === 1
          ? screen('suffix-only redraw', 2)
          : screen('raced idle prompt $ ', 5)
      }),
      // Baseline race: the pane settles between the attachment answer and the wait, so the wait
      // must still count that settle against the pre-fit generation.
      serializeRendererTerminalBuffer: vi
        .fn()
        .mockImplementationOnce(async () => {
          generation = 2
          return null
        })
        .mockResolvedValue(screen('raced idle prompt $ ', 5))
    })

    await vi.waitFor(() => expect(stream.snapshotText()).toContain('raced idle prompt $ '))
    expect(stream.snapshotText()).not.toContain('suffix-only redraw')
    expect(stream.runtime.waitForRendererTerminalSerializer).toHaveBeenCalledWith(
      'pty-1',
      1,
      undefined,
      expect.any(AbortSignal)
    )
    await stream.close()
  })

  it('replays a late recovery when readiness lands after the bounded initial response', async () => {
    vi.useFakeTimers()
    let mounted = false
    let signalWaitStarted!: () => void
    const waitStarted = new Promise<void>((resolve) => {
      signalWaitStarted = resolve
    })
    const stream = startUnmounted({
      resolveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-delayed' }),
      getPtyOutputSequence: vi.fn(() => (mounted ? 4 : 0)),
      waitForRendererTerminalSerializer: vi.fn(
        (_ptyId: string, _afterGeneration: number, timeoutMs: number | undefined) => {
          expect(timeoutMs).toBeUndefined()
          signalWaitStarted()
          return new Promise<boolean>((resolve) => {
            setTimeout(() => {
              mounted = true
              resolve(true)
            }, 3_001)
          })
        }
      ),
      serializeTerminalBuffer: vi.fn(async () =>
        mounted ? screen('delayed idle prompt $ ', 4) : screen('late suffix-only redraw', 1)
      ),
      serializeRendererTerminalBuffer: vi.fn(async () =>
        mounted ? screen('delayed idle prompt $ ', 4) : null
      )
    })

    await waitStarted
    await vi.advanceTimersByTimeAsync(3_000)
    await Promise.resolve()
    expect(stream.frames.length).toBeGreaterThan(0)
    expect(stream.snapshotText()).toContain('late suffix-only redraw')
    expect(stream.snapshotText()).not.toContain('delayed idle prompt $ ')

    await vi.advanceTimersByTimeAsync(1)
    await Promise.resolve()
    await Promise.resolve()

    expect(stream.snapshotText()).toContain('delayed idle prompt $ ')
    await stream.close()
  })

  it('recovers from the pre-mount generation when suffix state appears during the PTY wait', async () => {
    let generation = 0
    let headlessPresent = false
    const stream = startUnmounted({
      resolveLeafForHandle: vi.fn().mockReturnValue(null),
      waitForLeafPtyId: vi.fn(async () => {
        // A redraw may reach main before the PTY wait completes, but it does
        // not contain the legacy terminal's restored history.
        headlessPresent = true
        return 'pty-late-leaf'
      }),
      hasHeadlessTerminalState: vi.fn(() => headlessPresent),
      getRendererTerminalSerializerGenerationForHandle: vi.fn(() => 0),
      getRendererTerminalSerializerGeneration: vi.fn(() => generation),
      waitForRendererTerminalSerializer: vi.fn(async (_ptyId, afterGeneration) => {
        return generation > afterGeneration
      }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue(screen('suffix-only redraw', 1)),
      // Baseline race: the pre-PTY mount settles between the attachment answer and the wait, so the
      // wait must still count that settle against the pre-mount generation.
      serializeRendererTerminalBuffer: vi
        .fn()
        .mockImplementationOnce(async () => {
          generation = 1
          return null
        })
        .mockResolvedValue(screen('late leaf prompt $ '))
    })

    await vi.waitFor(() => expect(stream.snapshotText()).toContain('late leaf prompt $ '))
    expect(stream.runtime.requestRendererTerminalTabMount).toHaveBeenCalledTimes(1)
    expect(stream.runtime.waitForRendererTerminalSerializer).toHaveBeenCalledWith(
      'pty-late-leaf',
      0,
      undefined,
      expect.any(AbortSignal)
    )
    await stream.close()
  })

  it('cancels the mount-ready wait when the mobile subscription closes', async () => {
    let waitSignal: AbortSignal | undefined
    const stream = startUnmounted({
      waitForRendererTerminalSerializer: vi.fn<MountWait>((...args) => {
        waitSignal = args[3]
        return neverSettles(...args)
      })
    })

    await vi.waitFor(() =>
      expect(stream.runtime.waitForRendererTerminalSerializer).toHaveBeenCalled()
    )
    const closed = stream.close()

    expect(waitSignal?.aborted).toBe(true)
    await closed
  })
})

type PaneDouble = {
  /** What the desktop renderer's serializer answers; null when no pane is registered. */
  rendererScreen: () => string | null
  /** How long each renderer serialize takes; the IPC answers null after 750 ms when no pane replies. */
  rendererAnswerDelayMs?: number
  /** PTY output high-water; a pane printing continuously advances it on every read. */
  outputSequence?: () => number
  /** Renderer-ordered seq; null when the pane does not order output itself. */
  rendererSeq?: number | null
  /** What the preference order serves before any renderer probe. */
  chosenScreen?: string
  /** Live output that arrives while the subscription is still buffering. */
  pendingOutput?: string
  /** Output offset at the end of the pending chunk. */
  pendingOutputSeq?: number
  waitForRendererTerminalSerializer?: MountWait
}

// A daemon PTY reattached after a desktop restart has no headless model yet.
function subscribeMobile(pane: PaneDouble) {
  const stream = startUnmounted({
    getPtyOutputSequence: vi.fn(pane.outputSequence ?? (() => 4)),
    waitForRendererTerminalSerializer: vi.fn(
      pane.waitForRendererTerminalSerializer ?? neverSettles
    ),
    // The restored provider snapshot wins the preference order over the live renderer.
    serializeTerminalBuffer: vi.fn(async () => {
      if (pane.pendingOutput) {
        stream.listeners[0]?.(pane.pendingOutput, {
          seq: pane.pendingOutputSeq ?? 3,
          rawLength: pane.pendingOutput.length
        })
      }
      return screen(pane.chosenScreen ?? 'restored provider history', 2)
    }),
    serializeRendererTerminalBuffer: vi.fn(async () => {
      if (pane.rendererAnswerDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, pane.rendererAnswerDelayMs))
      }
      const data = pane.rendererScreen()
      const seq = pane.rendererSeq === undefined ? 4 : pane.rendererSeq
      return data === null
        ? null
        : {
            ...screen(data),
            ...(seq === null ? {} : { seq }),
            source: 'renderer' as const
          }
    })
  })
  return stream
}

describe('terminal subscribe for a pane the desktop already has mounted', () => {
  /** Subscribes and lets the renderer probe answer. */
  async function subscribeAndProbe(pane: PaneDouble, ms = 100) {
    vi.useFakeTimers()
    const subscription = subscribeMobile(pane)
    await vi.advanceTimersByTimeAsync(ms)
    return subscription
  }

  const expectSeeded = (subscription: ReturnType<typeof subscribeMobile>) =>
    expect(subscription.runtime.replaceHeadlessTerminalFromRendererSnapshotForRecovery)

  it('adopts the live renderer screen over the chosen snapshot without waiting out the mount deadline', async () => {
    // The renderer drops a mount request for a mounted tab, so no newer serializer settle ever arrives.
    const subscription = await subscribeAndProbe({
      chosenScreen: 'suffix-only redraw',
      rendererScreen: () => 'live desktop prompt $ '
    })
    expect(subscription.snapshotText()).toContain('live desktop prompt $ ')
    expect(subscription.snapshotText()).not.toContain('suffix-only redraw')
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(subscription.runtime.waitForRendererTerminalSerializer).not.toHaveBeenCalled()
    expectSeeded(subscription).toHaveBeenCalledWith(
      'pty-1',
      expect.objectContaining({ data: 'live desktop prompt $ ' }),
      []
    )
    await subscription.close()
  })

  it('adopts a renderer-ordered screen even while output is pending', async () => {
    // The screen's seq (4) is an exact seam inside the pending chunk (offsets 3..5), so only `z` replays.
    const subscription = await subscribeAndProbe({
      rendererScreen: () => 'ordered desktop prompt $ ',
      pendingOutput: 'Xz',
      pendingOutputSeq: 5
    })
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(subscription.snapshotText()).toContain('ordered desktop prompt $ ')
    expect(subscription.snapshotText()).not.toContain('restored provider history')
    expectSeeded(subscription).toHaveBeenCalledWith(
      'pty-1',
      expect.objectContaining({ data: 'ordered desktop prompt $ ', seq: 4 }),
      [{ data: 'z', seq: 5 }]
    )
    expect(subscription.outputText()).toBe('z')
    await subscription.close()
  })

  it('answers at once for a mounted pane whose screen is still empty', async () => {
    // A fresh shell that has printed nothing: the serializer is registered but its screen is blank.
    const subscription = await subscribeAndProbe({ rendererScreen: () => '' })
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    // A blank renderer must not erase history the chosen snapshot already carries.
    expect(subscription.snapshotText()).toContain('restored provider history')
    expectSeeded(subscription).not.toHaveBeenCalled()
    await subscription.close()
  })

  it('answers at once for a mounted pane whose output never settles', async () => {
    // A desktop agent printing continuously: every renderer serialize races a new byte.
    let sequence = 4
    const subscription = await subscribeAndProbe({
      rendererScreen: () => `agent frame ${sequence}`,
      outputSequence: () => (sequence += 1)
    })
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(subscription.runtime.waitForRendererTerminalSerializer).not.toHaveBeenCalled()
    // An unsettled screen has no exact seam against buffered output, so the chosen snapshot goes out.
    expect(subscription.snapshotText()).toContain('restored provider history')
    expectSeeded(subscription).not.toHaveBeenCalled()
    await subscription.close()
  })

  it('keeps the chosen snapshot for a seq-less mounted screen while output is pending', async () => {
    // Without a seq, the buffered chunk would replay on top of a screen that already holds it.
    const subscription = await subscribeAndProbe({
      rendererScreen: () => 'unordered desktop prompt $ ',
      rendererSeq: null,
      pendingOutput: 'pending byte'
    })
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(subscription.snapshotText()).toContain('restored provider history')
    expect(subscription.snapshotText()).not.toContain('unordered desktop prompt $ ')
    expectSeeded(subscription).not.toHaveBeenCalled()
    await subscription.close()
  })

  it('adopts a seq-less mounted screen when no output is pending', async () => {
    // Right after a deferred cold restore the pane is not renderer-ordered yet; nothing can replay twice.
    const subscription = await subscribeAndProbe({
      rendererScreen: () => 'unordered desktop prompt $ ',
      rendererSeq: null
    })
    expect(subscription.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(subscription.snapshotText()).toContain('unordered desktop prompt $ ')
    expectSeeded(subscription).toHaveBeenCalledWith(
      'pty-1',
      expect.objectContaining({ data: 'unordered desktop prompt $ ' }),
      []
    )
    await subscription.close()
  })

  it('still requests the mount and waits for its settle when no pane is registered', async () => {
    let mounted = false
    const subscription = await subscribeAndProbe({
      rendererScreen: () => (mounted ? 'mounted idle prompt $ ' : null),
      waitForRendererTerminalSerializer: (_ptyId, afterGeneration) => {
        expect(afterGeneration).toBe(1)
        return new Promise<boolean>((resolve) => {
          setTimeout(() => {
            mounted = true
            resolve(true)
          }, 500)
        })
      }
    })
    expect(subscription.runtime.requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    expect(subscription.snapshotText()).toBe('')
    // No pane is registered, so nothing may spend a terminal read (which can reach the provider) before the settle.
    expect(subscription.runtime.readTerminal).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(subscription.snapshotText()).toContain('mounted idle prompt $ ')
    expect(subscription.snapshotText()).not.toContain('restored provider history')
    await subscription.close()
  })

  it('keeps the chosen snapshot after the mount wait when a seq-less screen meets pending output', async () => {
    let mounted = false
    const subscription = await subscribeAndProbe(
      {
        rendererScreen: () => (mounted ? 'unordered mounted prompt $ ' : null),
        rendererSeq: null,
        pendingOutput: 'pending byte',
        waitForRendererTerminalSerializer: () =>
          new Promise<boolean>((resolve) => {
            setTimeout(() => {
              mounted = true
              resolve(true)
            }, 500)
          })
      },
      500
    )
    expect(subscription.runtime.requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    expect(subscription.snapshotText()).toContain('restored provider history')
    expectSeeded(subscription).not.toHaveBeenCalled()
    await subscription.close()
  })

  it('falls back to the mount wait within one serialize when the flag outlives its pane', async () => {
    // Nothing clears the flag when a tab closes over a live PTY; the IPC then answers null at its
    // 750 ms deadline while a busy PTY moves output under every attempt.
    let sequence = 4
    const subscription = await subscribeAndProbe(
      {
        rendererScreen: () => null,
        rendererAnswerDelayMs: 750,
        outputSequence: () => (sequence += 1)
      },
      750
    )
    expect(subscription.runtime.requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    await vi.advanceTimersByTimeAsync(2_999)
    expect(subscription.snapshotText()).toBe('')
    // Worst case: one serialize plus the 3 s mount deadline.
    await vi.advanceTimersByTimeAsync(1)
    expect(subscription.snapshotText()).toContain('restored provider history')
    expect(subscription.runtime.serializeRendererTerminalBuffer).toHaveBeenCalledTimes(1)
    await subscription.close()
  })
})

describe('terminal.subscribe blank-tab background mount', () => {
  /** An attached pty that already has a headless model and nothing to mount. */
  const startAttached = (overrides: Record<string, unknown>) =>
    startUnmounted({
      hasHeadlessTerminalState: vi.fn(() => true),
      getRendererTerminalSerializerGenerationForHandle: vi.fn(() => 0),
      getRendererTerminalSerializerGeneration: vi.fn(() => 0),
      waitForRendererTerminalSerializer: vi.fn(async () => false),
      ...overrides
    })

  it('does not mount a hidden tab for an already-aborted mobile subscribe', async () => {
    const controller = new AbortController()
    controller.abort()
    const { runtime } = stubSubscribeRuntime({
      resolveLeafForHandle: vi.fn().mockReturnValue(null),
      requestRendererTerminalTabMount: vi.fn(() => true),
      waitForLeafPtyId: vi.fn(),
      readTerminal: vi.fn()
    })

    await startSubscribe(runtime, binaryParams, { signal: controller.signal }).done

    expect(runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(runtime.waitForLeafPtyId).not.toHaveBeenCalled()
    expect(runtime.readTerminal).not.toHaveBeenCalled()
  })

  it('requests a renderer tab mount when a mobile subscribe has no headless model', async () => {
    // Why: stale preview text must not hide the missing live model/attachment.
    const callOrder: string[] = []
    const unsubscribeData = vi.fn()
    const requestRendererTerminalTabMount = vi.fn(() => {
      callOrder.push('request-mount')
      return true
    })
    const stream = startAttached({
      requestRendererTerminalTabMount,
      hasHeadlessTerminalState: vi.fn().mockReturnValue(false),
      subscribeToTerminalData: vi.fn(() => {
        callOrder.push('subscribe-data')
        return unsubscribeData
      }),
      readTerminal: vi.fn().mockResolvedValue({ tail: ['stale preview'], truncated: false }),
      serializeTerminalBuffer: vi.fn().mockResolvedValue(screen('stale snapshot', 4))
    })

    await vi.waitFor(() =>
      expect(requestRendererTerminalTabMount).toHaveBeenCalledWith('terminal-1')
    )
    expect(callOrder).toEqual(['subscribe-data', 'request-mount'])

    await stream.close()
    expect(unsubscribeData).toHaveBeenCalledTimes(1)
  })

  it('does not request a renderer tab mount when an attached terminal is legitimately blank', async () => {
    const stream = startAttached({})

    await vi.waitFor(() => expect(stream.runtime.handleMobileSubscribe).toHaveBeenCalled())

    expect(stream.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    await stream.close()
  })

  it('does not wait for a remount when the current snapshot came from the renderer', async () => {
    const stream = startAttached({
      hasHeadlessTerminalState: vi.fn().mockReturnValue(false),
      serializeTerminalBuffer: vi.fn().mockResolvedValue({
        ...screen('current renderer prompt $ '),
        source: 'renderer'
      })
    })

    await vi.waitFor(() => expect(stream.runtime.handleMobileSubscribe).toHaveBeenCalled())

    expect(stream.runtime.requestRendererTerminalTabMount).not.toHaveBeenCalled()
    expect(stream.runtime.waitForRendererTerminalSerializer).not.toHaveBeenCalled()
    await stream.close()
  })
})

describe('late renderer recovery keeps desktop history in main', () => {
  async function lateRendererRecovery(outputDuringDeepRead: boolean) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let outputSequence = 5
    let rendererReady!: (ready: boolean) => void
    let mounted = false
    const serializeRendererTerminalBuffer = vi.fn(
      async (_ptyId: string, opts?: { scrollbackRows?: number }) => {
        if (!mounted) {
          return null
        }
        if (opts?.scrollbackRows === 5000) {
          if (outputDuringDeepRead) {
            outputSequence = 6
          }
          return screen('desktop history', 5)
        }
        return { ...screen('phone history', 5), pendingEscapeTailAnsi: '\x1b[38;5;' }
      }
    )
    const replaceHeadlessTerminalFromRendererSnapshotForRecovery =
      vi.fn<(ptyId: string, seed: { data: string }) => void>()
    const stream = startUnmounted({
      resolveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-late' }),
      waitForRendererTerminalSerializer: vi.fn(
        () => new Promise<boolean>((resolve) => (rendererReady = resolve))
      ),
      getPtyOutputSequence: vi.fn(() => outputSequence),
      serializeRendererTerminalBuffer,
      replaceHeadlessTerminalFromRendererSnapshotForRecovery
    })
    // The mount wait times out, so the late renderer arrives through the live recovery path.
    await vi.advanceTimersByTimeAsync(3_000)
    mounted = true
    rendererReady(true)
    await vi.waitFor(() => expect(stream.snapshotText()).toContain('phone history'))
    await vi.waitFor(() =>
      expect(serializeRendererTerminalBuffer).toHaveBeenLastCalledWith('pty-late', {
        scrollbackRows: 5000
      })
    )
    await vi.advanceTimersByTimeAsync(0)
    const seeds = replaceHeadlessTerminalFromRendererSnapshotForRecovery.mock.calls.map(
      ([, seed]) => seed.data
    )
    stream.listeners[0]?.('196mtext', { seq: outputSequence + 8, rawLength: 8 })
    await stream.close()
    return {
      seeds,
      sent: frameTexts(stream.frames, TerminalStreamOpcode.SnapshotChunk),
      output: stream.outputText()
    }
  }

  it('publishes the phone recovery, then deepens main to desktop depth', async () => {
    const { seeds, sent } = await lateRendererRecovery(false)
    expect(sent).toContain('phone history')
    expect(seeds).toEqual(['phone history', 'desktop history'])
  })

  it('hands the phone the escape sequence the recovery screen ends inside', async () => {
    const { output } = await lateRendererRecovery(false)
    expect(output).toBe('\x1b[38;5;196mtext')
  })

  it('still publishes the phone recovery when output lands during the deeper read', async () => {
    const { seeds, sent } = await lateRendererRecovery(true)
    expect(sent).toContain('phone history')
    expect(seeds).toEqual(['phone history'])
  })
})

describe('terminal subscribe renderer recovery output ordering', () => {
  it('replays bytes absent from the renderer snapshot using its exact sequence boundary', async () => {
    let outputSequence = 0
    let rendererSerializeCalls = 0
    const stream = startUnmounted({
      waitForRendererTerminalSerializer: vi.fn().mockResolvedValue(true),
      getPtyOutputSequence: vi.fn(() => outputSequence),
      serializeRendererTerminalBuffer: vi.fn(async () => {
        rendererSerializeCalls += 1
        if (rendererSerializeCalls === 1) {
          outputSequence = 6
          stream.listeners[0]?.('during', { seq: 6, rawLength: 6 })
          return screen('stale renderer')
        }
        return screen('restored history', 0)
      }),
      replaceHeadlessTerminalFromRendererSnapshotForRecovery: vi.fn(() => {
        outputSequence = 11
        stream.listeners[0]?.('after', { seq: 11, rawLength: 5 })
      })
    })

    await vi.waitFor(() => expect(stream.outputText()).toBe('duringafter'))
    expect(stream.snapshotText()).toBe('restored history')
    expect(rendererSerializeCalls).toBe(2)
    await stream.close()
  })
})
