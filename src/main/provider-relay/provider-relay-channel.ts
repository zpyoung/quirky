import { isHighSurrogate, isLowSurrogate } from '../../shared/surrogate-safe-text-slice'
import type { DaemonClient } from '../daemon/client'
import {
  RELAY_WRITE_CHUNK_CHARS,
  type ProviderRelayAttachResult,
  type ProviderRelayListResult,
  type ProviderRelayRequest,
  type ProviderRelaySpawnResult,
  type ProviderRelaySpawnSpec
} from '../daemon/daemon-provider-relay-protocol'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../daemon/types'
import {
  isProviderRelayEvent,
  ProviderRelaySubscription,
  type ProviderRelaySink
} from './provider-relay-subscription'

export type { ProviderRelaySink } from './provider-relay-subscription'

const RELAY_REQUEST_TIMEOUT_MS = 10_000
const RELAY_SPAWN_CLOSE_TIMEOUT_MS = 30_000
const MAX_QUEUED_WRITES = 64
const MAX_QUEUED_CHARS = 32 * 1024 * 1024

type RelayClient = Pick<DaemonClient, 'request' | 'onEvent' | 'onDisconnected' | 'disconnect'>

type Binding = {
  subscription: ProviderRelaySubscription
  writeTail?: Promise<void>
  writeFailure?: Error
}

/** One authenticated socket pair. No request is replayed on a different daemon or connection. */
export class ProviderRelayChannel {
  private bindings = new Map<string, Binding>()
  private readonly attachedIds = new Set<string>()
  private readonly stopEvents: () => void
  private readonly stopDisconnects: () => void
  private disconnected = false
  private queuedWrites = 0
  private queuedChars = 0

  constructor(
    private readonly client: RelayClient,
    readonly protocolVersion: number,
    readonly daemonInstance: string,
    readonly supportsKeptSpawns = false,
    readonly supportsAcpPrompt = false,
    private readonly releaseNewer?: () => void
  ) {
    this.stopEvents = client.onEvent((event) => {
      if (isProviderRelayEvent(event)) {
        this.bindings.get(event.sessionId)?.subscription.receive(event)
      }
    })
    this.stopDisconnects = client.onDisconnected(() => this.invalidate())
  }

  bind(relayId: string, sink: ProviderRelaySink): () => void {
    if (this.disconnected) {
      throw new DaemonConnectionLostError('Provider relay channel is disconnected')
    }
    if (this.bindings.has(relayId)) {
      throw new DaemonProtocolError('Provider relay already has a sink on this channel')
    }
    const binding = { subscription: new ProviderRelaySubscription(sink) }
    this.bindings.set(relayId, binding)
    return () => this.unbind(relayId, binding)
  }

  async spawn(
    spec: ProviderRelaySpawnSpec,
    chatKey: string,
    signal?: AbortSignal
  ): Promise<ProviderRelaySpawnResult> {
    if (this.releaseNewer) {
      throw new DaemonProtocolError('A newer daemon only reconnects existing chats')
    }
    const launch = { spec, chatKey }
    try {
      return await this.request<ProviderRelaySpawnResult>(
        'relaySpawn',
        launch,
        RELAY_SPAWN_CLOSE_TIMEOUT_MS,
        signal
      )
    } catch (error) {
      if (
        !(error instanceof DaemonRequestTimeoutError) ||
        !this.supportsKeptSpawns ||
        this.disconnected ||
        signal?.aborted
      ) {
        throw error
      }
      // Only the same daemon and launch key can reconcile a missing spawn reply.
      return this.request(
        'relaySpawn',
        { chatKey, retry: true },
        RELAY_SPAWN_CLOSE_TIMEOUT_MS,
        signal
      )
    }
  }

  attach(
    relayId: string,
    fromSeq: number,
    knownReleasedThrough = 0
  ): Promise<ProviderRelayAttachResult> {
    if (this.disconnected) {
      return Promise.reject(new DaemonConnectionLostError('Provider relay channel is disconnected'))
    }
    const binding = this.bindings.get(relayId)
    if (!binding) {
      return Promise.reject(new DaemonProtocolError('Bind a provider relay sink before attaching'))
    }
    if (this.attachedIds.has(relayId)) {
      // Old replay frames on the stream carry no attachment generation.
      return Promise.reject(new DaemonProtocolError('Reattach a provider relay on a new channel'))
    }
    this.attachedIds.add(relayId)
    return binding.subscription.start(Math.max(fromSeq, knownReleasedThrough), () =>
      this.request('relayAttach', { relayId, fromSeq })
    )
  }

  write(relayId: string, data: string): Promise<void> {
    if (this.disconnected) {
      return Promise.reject(new DaemonConnectionLostError('Provider relay channel is disconnected'))
    }
    const binding = this.bindings.get(relayId)
    if (!binding?.subscription.acceptsWrites) {
      return Promise.reject(
        new DaemonProtocolError('Provider relay is not attached to this channel')
      )
    }
    if (binding.writeFailure) {
      return Promise.reject(binding.writeFailure)
    }
    if (data.length === 0) {
      return Promise.resolve()
    }
    if (
      this.queuedWrites >= MAX_QUEUED_WRITES ||
      this.queuedChars + data.length > MAX_QUEUED_CHARS
    ) {
      return Promise.reject(new DaemonProtocolError('Provider relay write queue is full'))
    }
    this.queuedWrites++
    this.queuedChars += data.length
    const job = (binding.writeTail ?? Promise.resolve())
      .then(() => this.writeChunks(relayId, binding, data))
      .finally(() => {
        this.queuedWrites--
        this.queuedChars -= data.length
      })
    binding.writeTail = job.then(
      () => {},
      () => {}
    )
    return job
  }

  async ack(relayId: string, seq: number, keepFrom?: number): Promise<void> {
    await this.request('relayAck', { relayId, seq, keepFrom })
  }

  async close(relayId: string, grace?: 'brief'): Promise<void> {
    await this.request('relayClose', { relayId, grace }, RELAY_SPAWN_CLOSE_TIMEOUT_MS)
  }

  async detach(relayId: string): Promise<void> {
    const binding = this.bindings.get(relayId)
    if (binding) {
      this.unbind(relayId, binding)
    }
    await this.request('relayDetach', { relayId })
  }

  list(): Promise<ProviderRelayListResult> {
    return this.request('relayList', undefined)
  }

  /** Close the pair, not the daemon or its children. */
  disconnect(): void {
    if (!this.disconnected) {
      this.client.disconnect()
      this.invalidate()
    }
  }

  private request<T>(
    type: ProviderRelayRequest['type'],
    payload: unknown,
    timeoutMs = RELAY_REQUEST_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<T> {
    if (this.disconnected) {
      return Promise.reject(new DaemonConnectionLostError('Provider relay channel is disconnected'))
    }
    return signal
      ? this.client.request(type, payload, timeoutMs, signal)
      : this.client.request(type, payload, timeoutMs)
  }

  private async writeChunks(relayId: string, binding: Binding, data: string): Promise<void> {
    if (binding.writeFailure) {
      throw binding.writeFailure
    }
    for (let offset = 0; offset < data.length;) {
      if (this.bindings.get(relayId) !== binding || !binding.subscription.acceptsWrites) {
        throw new DaemonConnectionLostError('Provider relay stopped receiving input')
      }
      let end = Math.min(offset + RELAY_WRITE_CHUNK_CHARS, data.length)
      if (
        end < data.length &&
        isHighSurrogate(data.charCodeAt(end - 1)) &&
        isLowSurrogate(data.charCodeAt(end))
      ) {
        end--
      }
      try {
        await this.request('relayWrite', { relayId, data: data.slice(offset, end) })
      } catch (error) {
        // An earlier chunk (or this one on timeout) may already be in the provider's stdin.
        binding.writeFailure = new Error(
          'Provider relay input stopped after an earlier write failed',
          {
            cause: error
          }
        )
        throw error
      }
      offset = end
    }
  }

  private unbind(relayId: string, binding: Binding): void {
    if (this.bindings.get(relayId) === binding) {
      this.bindings.delete(relayId)
      binding.subscription.stop()
    }
  }

  private invalidate(): void {
    if (this.disconnected) {
      return
    }
    this.disconnected = true
    this.releaseNewer?.()
    const bindings = this.bindings
    this.bindings = new Map()
    this.attachedIds.clear()
    // DaemonClient iterates its listener array directly; do not splice during dispatch.
    queueMicrotask(() => {
      this.stopEvents()
      this.stopDisconnects()
    })
    const lost = new DaemonConnectionLostError('Provider relay channel is disconnected')
    for (const { subscription } of bindings.values()) {
      subscription.stop(lost)
    }
    for (const { subscription } of bindings.values()) {
      subscription.sink.disconnected()
    }
  }
}
