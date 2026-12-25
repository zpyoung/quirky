import { z } from 'zod'
import {
  applyResourceFrame,
  LIVE_RESOURCE_CONTRACT,
  type ResourceCloseReason,
  type ResourceLocator,
  type ResourceView
} from '../../packages/plugin-sdk/live-resources'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../host-runtime-capabilities'
import { createNonSecureContextUuid } from '../non-secure-context-uuid'
import type { PluginLiveResourceSubscribeRequest } from '../rpc-contract/plugins-params'
import {
  pairedResourceAcknowledgement,
  pairedResourceMessage,
  type PairedResourceMessage,
  type PairedResourceUnavailableReason
} from './paired-live-resources'

const RETRY_DELAYS_MS = [500, 1000, 2000, 5000, 15_000, 30_000]
/** Two lost acknowledgements in a row still leave time for a third. */
const RENEWALS_PER_LEASE = 3

/** One paired host. Each host gets its own, so equal keys on two hosts never meet. */
export type PairedResourcePort = {
  /** What the connected host advertises. Rejects while it can't be reached. */
  capabilities: () => Promise<readonly string[]>
  /** Opens `plugins.liveResources.subscribe` with the handlers of `subscribeRuntimeRpc`. */
  subscribe: (
    request: PluginLiveResourceSubscribeRequest,
    handlers: PairedResourceHandlers
  ) => Promise<{ unsubscribe: () => void }>
  acknowledge: (params: { stream: string; sequence: number }) => Promise<unknown>
  /** Must never wait for a later connection, where it would end the stream that continues it. */
  release: (params: { handle: string }) => Promise<unknown>
}

export type PairedResourceHandlers = {
  onEvent: (result: unknown) => void
  onError: (error: unknown) => void
  onClose: () => void
}

export type PairedResourceTarget = {
  /** The plugin whose declared read and grants the view relies on. */
  reader: string
  resource: ResourceLocator
  /** The schema versions that this client can show. */
  schemas: readonly number[]
} & ({ projectKey: string; workspace?: string } | { projectKey?: undefined; workspace: string })

export type PairedResourceState =
  /** `view` is the last one, while the host may still let it be shown. */
  | { status: 'connecting'; view: ResourceView | null; clockOffset: number }
  /** Add `clockOffset` to the local time before asking `resourceViewState`. */
  | { status: 'live'; view: ResourceView; clockOffset: number }
  /** There is no stream. Use the read path that the host had before, such as an export. */
  | { status: 'unavailable'; reason: PairedResourceUnavailableReason | 'unsupported_host' }
  | { status: 'closed'; reason: ResourceCloseReason }

type Ready = Extract<PairedResourceMessage, { type: 'ready' }>
type FrameMessage = Extract<PairedResourceMessage, { type: 'frame' }>
type Settled = Extract<PairedResourceState, { status: 'unavailable' | 'closed' }>

/** These can pass without anyone changing a plugin or a grant. */
const PASSING_REASONS: readonly Settled['reason'][] = [
  'provider_failed',
  'too_many_subscriptions',
  'expired'
]

const accessDenied = z.union([
  z.object({ code: z.literal('unauthorized') }),
  z.object({ message: z.literal('scope_denied') })
])

/**
 * Follows one resource on one paired host, and resumes after a disconnect. What it holds never
 * proves access: the host decides on every subscribe whether the view may continue.
 */
export class PairedResourceFollower {
  /** Stays the same across reconnects, so the host replaces the old stream instead of adding one. */
  private readonly handle = createNonSecureContextUuid()
  private held: { view: ResourceView; grant: string } | null = null
  private clockOffset = 0
  private stream: { id: string; projectKey: string; sequence: number } | null = null
  /** Tells late events of an earlier connection from the current one's. */
  private attempt: symbol | null = null
  private connection: { unsubscribe: () => void } | null = null
  private failures = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private renewTimer?: ReturnType<typeof setInterval>
  private expiryTimer?: ReturnType<typeof setTimeout>
  /** Since the last acknowledgement failed. A transport that reconnects by itself reports nothing. */
  private isHostSilent = false
  private isReleased = false
  private isPaused = false

  constructor(
    private readonly port: PairedResourcePort,
    private readonly target: PairedResourceTarget,
    private readonly onState: (state: PairedResourceState) => void
  ) {
    void this.connect()
  }

  /** Call once nobody looks at the view. If the host never hears of it, the lease ends it. */
  release(): void {
    if (this.isReleased) {
      return
    }
    this.isReleased = true
    this.letGo()
    this.drop()
  }

  /** Call while the view is out of sight. What is held stays until it expires, for `resume`. */
  pause(): void {
    if (!this.isReleased && !this.isPaused) {
      this.isPaused = true
      this.letGo()
    }
  }

  /** Asks the host again, which decides whether the held view may continue. */
  resume(): void {
    if (this.isReleased || !this.isPaused) {
      return
    }
    this.isPaused = false
    this.failures = 0
    void this.connect()
    this.report()
  }

  private async connect(): Promise<void> {
    const attempt = Symbol('connection')
    this.attempt = attempt
    try {
      const capabilities = await this.port.capabilities()
      if (attempt !== this.attempt) {
        return
      }
      if (!capabilities.includes(PLUGIN_LIVE_RESOURCES_CAPABILITY)) {
        this.settle({ status: 'unavailable', reason: 'unsupported_host' })
        return
      }
      const connection = await this.port.subscribe(this.subscribeRequest(), {
        onEvent: (result) => attempt === this.attempt && this.receive(result),
        onError: (error) => attempt === this.attempt && this.fail(error),
        onClose: () => attempt === this.attempt && this.reconnect()
      })
      if (attempt === this.attempt) {
        this.connection = connection
      } else {
        connection.unsubscribe()
        if (this.isReleased || this.isPaused) {
          this.sendRelease()
        }
      }
    } catch (error) {
      if (attempt === this.attempt) {
        this.fail(error)
      }
    }
  }

  private subscribeRequest(): PluginLiveResourceSubscribeRequest {
    const { reader, resource, schemas, projectKey, workspace } = this.target
    return {
      handle: this.handle,
      contracts: [LIVE_RESOURCE_CONTRACT],
      schemas: [...schemas],
      reader,
      resource,
      ...(projectKey ? { projectKey } : {}),
      ...(workspace ? { workspace } : {}),
      ...(this.held ? { resume: { cursor: this.held.view.cursor, grant: this.held.grant } } : {})
    }
  }

  private receive(result: unknown): void {
    const parsed = pairedResourceMessage.safeParse(result)
    if (!parsed.success) {
      this.restart()
      return
    }
    const message = parsed.data
    switch (message.type) {
      case 'ready':
        this.begin(message)
        break
      case 'frame':
        this.apply(message)
        break
      case 'unavailable':
        this.stream = null
        this.settle({ status: 'unavailable', reason: message.reason })
        break
      case 'end':
        this.reconnect()
        break
    }
  }

  /** Arrives again when the transport itself subscribed again. */
  private begin({ stream: id, projectKey, resumed, leaseMs }: Ready): void {
    if (this.target.projectKey && this.target.projectKey !== projectKey) {
      this.restart()
      return
    }
    this.stream = { id, projectKey, sequence: 0 }
    this.isHostSilent = false
    if (!resumed) {
      this.drop()
    }
    clearInterval(this.renewTimer)
    this.renewTimer = setInterval(() => this.acknowledge(), leaseMs / RENEWALS_PER_LEASE)
    this.report()
  }

  private apply({ sequence, grant, sentAt, frame }: FrameMessage): void {
    const { stream } = this
    if (!stream) {
      this.restart()
      return
    }
    if (sequence <= stream.sequence) {
      this.acknowledge()
      return
    }
    if (sequence > stream.sequence + 1 && frame.kind !== 'closed') {
      this.reconnect()
      return
    }
    if (this.held && this.held.grant !== grant) {
      this.drop()
    }
    const next = applyResourceFrame(this.held?.view ?? null, frame, {
      resource: { ...this.target.resource, projectKey: stream.projectKey },
      schemas: [...this.target.schemas]
    })
    if (next.status === 'updated') {
      stream.sequence = sequence
      this.isHostSilent = false
      this.failures = 0
      this.held = { view: next.view, grant }
      this.clockOffset = sentAt - Date.now()
      this.expireIn(next.view.expiresAt - sentAt)
      this.acknowledge()
      this.report()
    } else if (next.status === 'closed') {
      this.stream = null
      if (next.reason === 'released') {
        this.restart()
      } else {
        this.settle(next)
      }
    } else if (next.reason === 'replaced') {
      this.settle({ status: 'closed', reason: 'replaced' })
    } else if (next.reason === 'unsupported_client' || next.reason === 'unsupported_version') {
      this.settle({ status: 'unavailable', reason: next.reason })
    } else if (next.reason === 'gap' && this.held) {
      this.reconnect()
    } else {
      this.restart()
    }
  }

  /** Repeats the last sequence when nothing new came, which renews the lease. */
  private acknowledge(): void {
    const { stream } = this
    if (!stream) {
      return
    }
    const { id, sequence } = stream
    this.port
      .acknowledge({ stream: id, sequence })
      .then((answer) => {
        const isGone = pairedResourceAcknowledgement.safeParse(answer).data?.held === false
        if (isGone && this.stream === stream) {
          this.reconnect()
        } else {
          this.hear(stream, true)
        }
      })
      // The next renewal says the same again.
      .catch(() => this.hear(stream, false))
  }

  private hear(stream: PairedResourceFollower['stream'], isAnswer: boolean): void {
    if (this.stream === stream && this.isHostSilent === isAnswer) {
      this.isHostSilent = !isAnswer
      this.report()
    }
  }

  private expireIn(delayMs: number): void {
    clearTimeout(this.expiryTimer)
    this.expiryTimer = setTimeout(() => {
      this.drop()
      if (this.isPaused) {
        this.report()
      } else {
        this.reconnect()
      }
    }, delayMs)
  }

  private fail(error: unknown): void {
    if (accessDenied.safeParse(error).success) {
      this.stream = null
      this.settle({ status: 'closed', reason: 'revoked' })
    } else {
      this.reconnect()
    }
  }

  /** What is held can't continue, so the next connection starts over. */
  private restart(): void {
    this.drop()
    this.reconnect()
  }

  private reconnect(): void {
    this.detach()
    this.retryLater()
    // Last, because the listener may release this.
    this.report()
  }

  private retryLater(): void {
    const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]
    this.failures += 1
    clearTimeout(this.retryTimer)
    // Spread out, so a host that comes back doesn't hear from every view at once.
    this.retryTimer = setTimeout(() => void this.connect(), delay * (0.5 + Math.random() / 2))
  }

  private settle(state: Settled): void {
    if (this.stream) {
      this.letGo()
    } else {
      this.detach()
    }
    this.drop()
    if (PASSING_REASONS.includes(state.reason)) {
      this.retryLater()
    }
    this.onState(state)
  }

  private letGo(): void {
    this.sendRelease()
    this.detach()
  }

  private sendRelease(): void {
    this.port.release({ handle: this.handle }).catch(() => undefined)
  }

  private detach(): void {
    this.attempt = null
    this.stream = null
    clearInterval(this.renewTimer)
    clearTimeout(this.retryTimer)
    const { connection } = this
    this.connection = null
    connection?.unsubscribe()
  }

  private drop(): void {
    this.held = null
    clearTimeout(this.expiryTimer)
  }

  private report(): void {
    const { held, stream, clockOffset } = this
    if (this.isReleased) {
      return
    }
    // After `ready` a resumed view is confirmed only by its first frame.
    this.onState(
      held && stream && stream.sequence > 0 && !this.isHostSilent
        ? { status: 'live', view: held.view, clockOffset }
        : { status: 'connecting', view: held?.view ?? null, clockOffset }
    )
  }
}
