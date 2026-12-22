import { vitestRecordingScheduler } from './vitest-recording-scheduler'
import type { RecordingScheduler } from './recording-scenario'
import type { ConnectionState, RpcResponse } from '../../transport/types'
import type { RpcClient } from '../../transport/rpc-client'
import { buildDirectRpcWireRequest } from '../../transport/rpc-envelope-fields'
import { RpcClientRequestTracker } from '../../transport/rpc-client-request-tracker'
import { RpcClientStreamRegistry } from '../../transport/rpc-client-stream-registry'
import { createStableLogicalRpcClient } from '../../transport/stable-logical-rpc-client'
import { markRpcDeliveryUnknown } from '../../transport/rpc-delivery-ambiguity'
import {
  captureArguments,
  captureValue,
  observeSettlement,
  type Settlement
} from './recording-values'
import { createWriteOrdinal, type WriteOrdinal } from './write-ordinal'
import type { Rejection } from './recording-scenario'

/** What a product stream listener threw on one delivered frame. */
type FrameListenerCrash = { readonly error: unknown }

/** Named once so the two layers of the seam spell the operation's own call the same way. */
type SendRequestArgs = Parameters<RpcClient['sendRequest']>

/** A transport under test, under the recorder's instrumentation; the engine never loads it. */
export type ScriptedClientWrapper = (client: RpcClient) => RpcClient

/** The one device identity every recorded frame carries; nothing here reads a keychain. */
const DEVICE_TOKEN = 'recording-device'

export class ScriptedRpcTransport {
  readonly requests: {
    name: string
    ordinal: number
    args: ReturnType<typeof captureArguments>
    settlement: Settlement
  }[] = []
  readonly payloads: { name: string; ordinal: number; json: string }[] = []
  readonly client: RpcClient
  readonly logical
  private counts = new Map<string, number>()
  private bindings = new Map<string, { id: string; params: unknown; completed: boolean }>()
  private aliases = new Map<string, string>()
  private openStreams = new Map<
    string,
    { id: string; params: unknown; deliver: (response: RpcResponse) => boolean }
  >()
  private readonly registries: RpcClientStreamRegistry[] = []
  /** Wire id to the last payload published under it, for teardown names. */
  private readonly streamPayloads = new Map<string, string>()
  private activeName = ''
  /** A queue, because a wrapper may forward asynchronously. */
  private names: string[] = []
  private opening = false
  private listenerCrash: FrameListenerCrash | null = null
  private frameCount = 0
  private state: ConnectionState = 'connected'
  private listeners = new Set<(state: ConnectionState) => void>()
  private rejects = new Map<string, (error: Error) => void>()
  private tracker = new RpcClientRequestTracker({
    nextId: () => this.nextFrameId(),
    getState: () => this.state,
    waitForConnected: async () => {
      if (this.state !== 'connected') {
        throw new Error('Scripted transport disconnected')
      }
    },
    sendFrame: (frame) => {
      const payload = buildDirectRpcWireRequest(frame, DEVICE_TOKEN)
      const name = this.wireNames.shift()
      if (!name) {
        throw new Error('Unbound physical request')
      }
      this.bindings.set(name, { id: payload.id, params: payload.params, completed: false })
      this.publish(name, payload)
      return true
    }
  })
  private wireNames: string[] = []

  /** `now` is the virtual clock; `wrapClient` puts a transport under test. */
  constructor(
    private readonly now: () => number = () => 0,
    private readonly nextWriteOrdinal: WriteOrdinal = createWriteOrdinal(),
    wrapClient: ScriptedClientWrapper = (client) => client
  ) {
    const session = this.session()
    this.logical = createStableLogicalRpcClient(session, 'lan')
    // The recorder wraps the call outside, and names it for the logical client inside.
    const inner = wrapClient({
      ...this.logical,
      sendRequest: (...args: SendRequestArgs) => {
        // One name per physical send; both a wrapper that invents a send and one that swallows it
        // throw.
        const name = this.names.shift() ?? '(no logical request)'
        if (name.slice(0, name.lastIndexOf('#')) !== args[0]) {
          throw new Error(`A physical send of ${args[0]} cannot take the name ${name}`)
        }
        this.activeName = name
        return this.logical.sendRequest(...args)
      }
    })
    this.client = {
      ...inner,
      // Outermost, so the ordinal is taken when the operation calls, not when a wrapper forwards.
      sendRequest: (...args: SendRequestArgs) => {
        const name = this.occurrence(args[0])
        this.names.push(name)
        const request = {
          name,
          ordinal: this.nextWriteOrdinal(),
          args: captureArguments(args),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pending settlement has no settledAt yet.
          settlement: { status: 'pending', startedAt: this.now() } as Settlement
        }
        this.requests.push(request)
        const promise = inner.sendRequest(...args)
        observeSettlement(promise, this.now, (state) => {
          request.settlement = state
        })
        return promise
      }
    }
  }

  private session(): RpcClient {
    // One stream registry per physical session, like `DirectRpcClient`; the request tracker is
    // shared.
    const streams: RpcClientStreamRegistry = new RpcClientStreamRegistry({
      nextId: () => this.nextFrameId(),
      getState: () => this.state,
      sendFrame: (frame) => {
        const payload = buildDirectRpcWireRequest(frame, DEVICE_TOKEN)
        const name = this.occurrence(payload.method)
        // Only a subscribe opens a stream; unsubscribes pass through this hook too.
        if (this.opening) {
          this.openStreams.set(name, {
            id: payload.id,
            params: payload.params,
            deliver: (response) => streams.handleResponse(response)
          })
        }
        // Outside the `opening` guard: a cutover replay re-sends the id under a new occurrence.
        this.streamPayloads.set(payload.id, name)
        this.publish(name, payload)
        return true
      }
    })
    this.registries.push(streams)
    return {
      sendRequest: (...args) => {
        const name = this.activeName
        this.wireNames.push(name)
        return new Promise<RpcResponse>((resolve, reject) => {
          this.rejects.set(name, reject)
          this.tracker.sendRequest(...args).then(resolve, reject)
        })
      },
      subscribe: (method, params, onData, options) => {
        this.opening = true
        try {
          return streams.subscribe(
            method,
            params,
            (result) => this.deliverToListener(onData, result),
            options
          )
        } finally {
          this.opening = false
        }
      },
      updateTerminalSubscriptionViewport: (terminal, viewport) =>
        streams.updateTerminalViewport(terminal, viewport),
      getState: () => this.state,
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => 0,
      onStateChange: (listener) => {
        this.listeners.add(listener)
        return () => {
          this.listeners.delete(listener)
        }
      },
      notifyForeground: () => {},
      close: () => {
        this.tracker.rejectAll('Connection closed', { deliveryUnknown: true })
      }
    }
  }

  private nextFrameId(): string {
    return `frame-${++this.frameCount}`
  }

  /** Read off the registry; a mirror would reproduce the product's bookkeeping. */
  registeredStreams(): { method: string; payload: string | null; cancelled: boolean }[] {
    return this.registries.flatMap((registry) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is checked on the next line, and the registry is the one this transport constructed.
      const streams = (registry as unknown as { streams?: unknown }).streams
      if (!(streams instanceof Map)) {
        throw new Error('RpcClientStreamRegistry no longer holds its open streams in `streams`')
      }
      return [...streams].map(
        ([id, stream]: [string, { method?: unknown; cancelled?: unknown }]) => {
          if (typeof stream.method !== 'string') {
            throw new Error(`Registered stream ${id} has no method`)
          }
          // Cancelled means closed but awaiting its subscription id.
          return {
            method: stream.method,
            payload: this.streamPayloads.get(id) ?? null,
            cancelled: stream.cancelled === true
          }
        }
      )
    })
  }

  /** Stashes the listener's throw and rethrows it, so the registry behaves as on a device. */
  private deliverToListener(onData: (result: unknown) => void, result: unknown): void {
    try {
      onData(result)
    } catch (error) {
      this.listenerCrash = { error }
      throw error
    }
  }

  /** Reads the stash through the declared type, which assigning it in `frame` would narrow away. */
  private takeListenerCrash(): FrameListenerCrash | null {
    const crash = this.listenerCrash
    this.listenerCrash = null
    return crash
  }

  /** One occurrence counter per method, so a subscribe payload is named the way a request is. */
  private occurrence(method: string): string {
    const next = (this.counts.get(method) ?? 0) + 1
    this.counts.set(method, next)
    return `${method}#${next}`
  }

  private publish(name: string, value: unknown): void {
    this.payloads.push({ name, ordinal: this.nextWriteOrdinal(), json: JSON.stringify(value) })
  }

  /** A listener throw is returned as the recording; a mismatched scenario still throws. */
  frame(name: string, params: unknown, reply: unknown): FrameListenerCrash | null {
    const stream = this.openStreams.get(name)
    if (!stream) {
      throw new Error(`Missing subscription payload: ${name}`)
    }
    if (JSON.stringify(captureValue(stream.params)) !== JSON.stringify(captureValue(params))) {
      throw new Error(`Subscribe params mismatch: ${name}`)
    }
    this.takeListenerCrash()
    let routed = false
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario supplies the response as JSON; the wire id is the transport’s.
      routed = stream.deliver({ ...(reply as object), id: stream.id } as RpcResponse)
    } catch (error) {
      // Only the product listener's own throw is a recording; anything the registry raised on its
      // way to the listener is the scenario no longer matching, and stays loud.
      const crashed = this.takeListenerCrash()
      if (!crashed || crashed.error !== error) {
        throw error
      }
      return crashed
    }
    const crash = this.takeListenerCrash()
    if (crash) {
      return crash
    }
    if (!routed) {
      // Streaming responses never land here, so the scenario has stopped matching.
      throw new Error(`No open stream for frame: ${name}`)
    }
    return null
  }

  /** Whether a scripted name names a request that was sent and is still waiting for its reply. */
  outstanding(name: string): boolean {
    const binding = this.bindings.get(this.aliases.get(name) ?? name)
    return binding !== undefined && !binding.completed
  }

  bind(alias: string, name: string, params: unknown): void {
    name = this.aliases.get(name) ?? name
    const binding = this.bindings.get(name)
    if (!binding || this.aliases.has(alias)) {
      throw new Error(`Invalid request binding: ${alias}`)
    }
    if (JSON.stringify(captureValue(binding.params)) !== JSON.stringify(captureValue(params))) {
      throw new Error(`Binding params mismatch: ${alias}`)
    }
    this.aliases.set(alias, name)
  }

  complete(name: string, params: unknown, reply: unknown, rejection?: Rejection): void {
    const alias = this.aliases.get(name)
    const requestedName = alias ?? name
    const method = requestedName.split('#')[0]
    if (
      !alias &&
      [...this.bindings].filter(([key, value]) => key.split('#')[0] === method && !value.completed)
        .length > 1
    ) {
      throw new Error(`Concurrent requests require a logical binding: ${name}`)
    }
    name = requestedName
    const binding = this.bindings.get(name)
    if (!binding || binding.completed) {
      throw new Error(`Missing or completed request: ${name}`)
    }
    if (JSON.stringify(captureValue(binding.params)) !== JSON.stringify(captureValue(params))) {
      throw new Error(`Request params mismatch: ${name}`)
    }
    binding.completed = true
    if (rejection) {
      const error =
        rejection.category === 'TypeError'
          ? new TypeError(rejection.message)
          : new Error(rejection.message)
      if (rejection.deliveryUnknown) {
        markRpcDeliveryUnknown(error)
      }
      // Resolve the physical tracker to cancel its deadline before injecting the scripted rejection.
      this.rejects.get(name)?.(error)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario asked for a null result, which is a reply shape a host can send.
      this.tracker.resolve({ id: binding.id, ok: true, result: null } as RpcResponse)
    } else {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario supplies the reply as JSON; the wire id is the transport’s.
      this.tracker.resolve({ ...(reply as object), id: binding.id } as RpcResponse)
    }
  }

  disconnect(): void {
    this.state = 'disconnected'
    this.tracker.rejectAll('Connection lost', { deliveryUnknown: true })
    for (const listener of this.listeners) {
      listener(this.state)
    }
  }

  async cutover(): Promise<void> {
    await this.logical.migrateTo(this.session(), 'tailscale')
  }

  dispose(): void {
    this.logical.close()
  }
}

/** A transport on a fresh recording clock, torn down however `drive` ends. */
export async function withScriptedTransport<Result>(
  drive: (transport: ScriptedRpcTransport, clock: RecordingScheduler) => Promise<Result>
): Promise<Result> {
  const clock = vitestRecordingScheduler()
  await clock.start()
  const transport = new ScriptedRpcTransport(clock.elapsed)
  try {
    return await drive(transport, clock)
  } finally {
    transport.dispose()
    await clock.flush()
    clock.stop()
  }
}
