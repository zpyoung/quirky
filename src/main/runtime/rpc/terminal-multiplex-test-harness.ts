import { expect, vi } from 'vitest'
import { RpcDispatcher } from './dispatcher'
import type { RpcRequest } from './core'
import type { QuirkyRuntimeService, RuntimeTerminalDataMeta } from '../quirky-runtime'
import { TERMINAL_METHODS } from './methods/terminal'
import type { RuntimeTerminalWait } from '../../../shared/runtime-types'
import { createSubscriptionRegistryDouble } from './subscription-registry-test-double'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  decodeTerminalStreamText,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  type TerminalStreamFrame
} from '../../../shared/terminal-stream-protocol'

export const SET_OUTPUT_PAUSED_OPCODE = 16 as TerminalStreamOpcode
export const WRITE_UNAVAILABLE_OPCODE = 17 as TerminalStreamOpcode

export type DataListener = (data: string, meta?: RuntimeTerminalDataMeta) => void
export type StreamFrames = Uint8Array<ArrayBufferLike>[]
export type FrameHandlers = Map<number, (frame: TerminalStreamFrame) => void>

export function stubRuntime(overrides: Partial<QuirkyRuntimeService> = {}): QuirkyRuntimeService {
  // Why: every terminal subscription registers at admission, even one that never reaches a pty.
  const registry = createSubscriptionRegistryDouble()
  const serializeAuthoritativeTerminalBuffer =
    overrides.serializeAuthoritativeTerminalBuffer ??
    ((ptyId: string, opts?: { scrollbackRows?: number }) =>
      overrides.serializeTerminalBuffer?.(ptyId, opts))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This partial runtime supplies the terminal RPC methods these tests invoke.
  return {
    getRuntimeId: () => 'test-runtime',
    subscribeToPtyExit: vi.fn(() => vi.fn()),
    // Why: every multiplex stream registers as a remote view subscriber for
    // Phase-5 query-authority suppression (terminal-query-authority.md).
    registerRemoteTerminalViewSubscriber: () => () => {},
    isSoleRemoteTerminalQueryOwner: () => false,
    answerYieldedTerminalQueries: vi.fn(),
    // Why: the multiplex subscribe path resolves handles via
    // resolveLiveLeafForHandle (#7718). Default to a live pty so tests that
    // only stub the legacy resolveLeafForHandle still bind; tests that need a
    // null/stale leaf override this explicitly.
    resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
    requestRendererTerminalTabMount: vi.fn().mockReturnValue(true),
    updateRemoteDesktopViewer: vi.fn().mockResolvedValue(true),
    unregisterRemoteDesktopViewer: vi.fn().mockResolvedValue(true),
    unregisterRemoteDesktopViewers: vi.fn().mockResolvedValue(true),
    isPtyResizeDrivenRemotely: vi.fn().mockReturnValue(false),
    getRemoteDesktopFitHold: vi.fn().mockReturnValue({ mode: 'desktop-fit', cols: 120, rows: 40 }),
    isRemoteDesktopViewerOwner: vi.fn().mockReturnValue(false),
    serializeAuthoritativeTerminalBuffer,
    getPtyOutputSequence: vi.fn().mockReturnValue(0),
    registerOwnedSubscriptionCleanup: registry.registerOwnedSubscriptionCleanup,
    ...overrides
  } as QuirkyRuntimeService
}

export function makeRequest(method: string, params?: unknown): RpcRequest {
  return { id: 'req-1', authToken: 'tok', method, params }
}

export function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/** A `serializeTerminalBuffer` whose calls stay pending until the test settles them. */
export function heldSnapshots<T>() {
  const pending: ((snapshot: T) => void)[] = []
  const serialize = vi.fn(() => new Promise<T>((resolve) => pending.push(resolve)))
  return { pending, serialize }
}

/** `waitForLeafPtyId` double that settles on demand and rejects on abort, like the runtime. */
export function pendingPtyWaits() {
  const waits: { handle: string; signal?: AbortSignal; resolve: (ptyId: string) => void }[] = []
  const waitForLeafPtyId = vi.fn(
    (handle: string, _timeoutMs?: number, signal?: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('request_aborted'))
          return
        }
        signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
          once: true
        })
        waits.push({ handle, signal, resolve })
      })
  )
  return { waits, waitForLeafPtyId }
}

/** Counts live registrations so a leaked or double-released one shows up. */
export function countedRegistrations() {
  let live = 0
  const register = vi.fn(() => {
    live += 1
    let released = false
    return () => {
      if (!released) {
        released = true
        live -= 1
      }
    }
  })
  return { register, live: () => live }
}

export function decodeFrames(frames: StreamFrames): TerminalStreamFrame[] {
  return frames.flatMap((bytes) => {
    const frame = decodeTerminalStreamFrame(bytes)
    return frame ? [frame] : []
  })
}

export function framesOf(frames: StreamFrames, opcode: TerminalStreamOpcode) {
  return decodeFrames(frames).filter((frame) => frame.opcode === opcode)
}

export function frameTexts(frames: StreamFrames, opcode: TerminalStreamOpcode): string[] {
  return framesOf(frames, opcode).map((frame) => decodeTerminalStreamText(frame.payload))
}

export const outputText = (frames: StreamFrames): string =>
  frameTexts(frames, TerminalStreamOpcode.Output).join('')

export const snapshotText = (frames: StreamFrames): string =>
  frameTexts(frames, TerminalStreamOpcode.SnapshotChunk).join('')

export const byteTotal = (frames: TerminalStreamFrame[]): number =>
  frames.reduce((total, frame) => total + frame.payload.byteLength, 0)

/** Decoded JSON of the first SnapshotStart frame, or undefined when none was sent. */
export function snapshotStart<T = Record<string, unknown>>(frames: StreamFrames) {
  const [start] = framesOf(frames, TerminalStreamOpcode.SnapshotStart)
  return start && decodeTerminalStreamJson<T>(start.payload)
}

export const results = (messages: string[]) => messages.map((message) => JSON.parse(message).result)

export const resultTypes = (messages: string[]): unknown[] =>
  results(messages).map((result) => result?.type)

export const resultsOfType = (messages: string[], type: string) =>
  results(messages).filter((result) => result?.type === type)

export function waitForResult(messages: string[], type: string, count = 1) {
  return vi.waitFor(() => expect(resultsOfType(messages, type)).toHaveLength(count))
}

export function sendStreamFrame(
  handlers: FrameHandlers,
  streamId: number,
  opcode: TerminalStreamOpcode,
  payload: string | object = new Uint8Array(),
  seq = 1,
  wireStreamId = streamId
): void {
  const bytes =
    payload instanceof Uint8Array
      ? payload
      : typeof payload === 'string'
        ? encodeTerminalStreamText(payload)
        : encodeTerminalStreamJson(payload)
  handlers.get(streamId)?.(
    decodeTerminalStreamFrame(
      encodeTerminalStreamFrame({ opcode, streamId: wireStreamId, seq, payload: bytes })
    )!
  )
}

export function streamSink() {
  const messages: string[] = []
  const binaryFrames: StreamFrames = []
  const handlers: FrameHandlers = new Map()
  return {
    messages,
    binaryFrames,
    handlers,
    reply: (message: string): void => {
      messages.push(message)
    },
    transport: {
      sendBinary: (bytes: Uint8Array<ArrayBufferLike>): void => {
        binaryFrames.push(bytes)
      },
      registerBinaryStreamHandler: (
        streamId: number,
        handler: (frame: TerminalStreamFrame) => void
      ) => {
        handlers.set(streamId, handler)
        return () => {
          if (handlers.get(streamId) === handler) {
            handlers.delete(streamId)
          }
        }
      }
    }
  }
}

export type MultiplexOptions = {
  connectionId?: string
  signal?: AbortSignal
  /** Collects reply types and `snapshot` markers in wire order. */
  trace?: string[]
}

const SNAPSHOT_OPCODES: unknown[] = [
  TerminalStreamOpcode.SnapshotStart,
  TerminalStreamOpcode.SnapshotChunk,
  TerminalStreamOpcode.SnapshotEnd
]

/** Runtime double for a live desktop-sized pty; `overrides` replace any runtime method. */
export function multiplexRuntime(overrides: Partial<QuirkyRuntimeService> = {}) {
  const registry = createSubscriptionRegistryDouble()
  const listeners = new Map<string, DataListener>()
  const runtime = stubRuntime({
    readTerminal: vi.fn().mockResolvedValue({ tail: [], truncated: false }),
    serializeTerminalBuffer: vi.fn().mockResolvedValue({ data: 'snapshot', cols: 120, rows: 40 }),
    getTerminalSize: vi.fn().mockReturnValue({ cols: 120, rows: 40 }),
    getMobileDisplayMode: vi.fn().mockReturnValue('auto'),
    getLayout: vi.fn().mockReturnValue({ seq: 1 }),
    subscribeToTerminalData: vi.fn((ptyId: string, listener: DataListener) => {
      listeners.set(ptyId, listener)
      return vi.fn()
    }),
    subscribeToTerminalResize: vi.fn().mockReturnValue(vi.fn()),
    subscribeToFitOverrideChanges: vi.fn().mockReturnValue(vi.fn()),
    subscribeToDriverChanges: vi.fn().mockReturnValue(vi.fn()),
    getTerminalFitOverride: vi.fn().mockReturnValue(null),
    getDriver: vi.fn().mockReturnValue({ kind: 'idle' }),
    sendTerminal: vi.fn().mockResolvedValue({ accepted: true }),
    updateDesktopViewport: vi.fn().mockResolvedValue(true),
    waitForTerminal: vi.fn(() => new Promise<RuntimeTerminalWait>(() => {})),
    registerSubscriptionCleanup: vi.fn(registry.registerSubscriptionCleanup),
    registerOwnedSubscriptionCleanup: vi.fn(registry.registerOwnedSubscriptionCleanup),
    cleanupSubscription: vi.fn(registry.cleanupSubscription),
    cleanupSubscriptionIfOwnedByConnection: vi.fn(registry.cleanupSubscriptionIfOwnedByConnection),
    cleanupSubscriptionsForConnection: vi.fn(registry.cleanupSubscriptionsForConnection),
    ...overrides
  })
  return { runtime, registry, listeners }
}

/** Opens `terminal.multiplex` over a recording transport. */
export function startMultiplex(
  overrides: Partial<QuirkyRuntimeService> = {},
  { connectionId = 'conn-1', signal, trace }: MultiplexOptions = {}
) {
  const sink = streamSink()
  const { runtime, registry, listeners } = multiplexRuntime(overrides)
  const dispatchPromise = new RpcDispatcher({
    runtime,
    methods: TERMINAL_METHODS
  }).dispatchStreaming(
    makeRequest('terminal.multiplex', {}),
    (message) => {
      sink.reply(message)
      trace?.push(JSON.parse(message).result?.type)
    },
    {
      signal,
      connectionId,
      ...sink.transport,
      sendBinary: (bytes) => {
        sink.transport.sendBinary(bytes)
        if (SNAPSHOT_OPCODES.includes(decodeTerminalStreamFrame(bytes)?.opcode)) {
          trace?.push('snapshot')
        }
      }
    }
  )
  const send = (
    streamId: number,
    opcode: TerminalStreamOpcode,
    payload?: string | object,
    seq?: number
  ): void => sendStreamFrame(sink.handlers, streamId, opcode, payload, seq)
  return {
    ...sink,
    registry,
    runtime,
    dispatchPromise,
    send,
    subscribe: (params: object, seq = 1): void =>
      send(0, TerminalStreamOpcode.Subscribe, params, seq),
    emit: (data: string, meta?: RuntimeTerminalDataMeta, ptyId = 'pty-1'): void =>
      listeners.get(ptyId)?.(data, meta),
    listeners,
    ready: () => waitForResult(sink.messages, 'ready'),
    subscribed: (count = 1) => waitForResult(sink.messages, 'subscribed', count),
    close: async (): Promise<void> => {
      registry.cleanupSubscription(`terminal-multiplex:${connectionId}`)
      await dispatchPromise
    }
  }
}

export type MultiplexHarness = ReturnType<typeof startMultiplex>

export function desktopSubscribeParams(
  capabilities: Record<string, 1> = { ackOutput: 1, desktopViewportClaims: 1 }
) {
  return {
    streamId: 7,
    terminal: 'terminal-1',
    client: { id: 'desktop-1', type: 'desktop' },
    capabilities,
    viewport: { cols: 120, rows: 40 }
  }
}

/** A subscribed desktop pane on stream 7, with the initial snapshot frames already drained. */
export async function openDesktopPane(
  overrides: Partial<QuirkyRuntimeService> = {},
  capabilities?: Record<string, 1>
) {
  const harness = startMultiplex(overrides)
  await harness.ready()
  harness.subscribe(desktopSubscribeParams(capabilities))
  await harness.subscribed()
  harness.binaryFrames.splice(0)
  return harness
}
