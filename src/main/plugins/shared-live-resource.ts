import type {
  ResourceChange,
  ResourceCloseReason,
  ResourceSnapshot,
  ResourceView
} from '../../packages/plugin-sdk/live-resources'
import type { LiveResourceOpenResult } from '../../shared/plugins/live-resources'
import { SOURCE_EXPIRY_MARGIN_MS } from './derived-live-resource'
import { LiveResourceChanges } from './live-resource-changes'
import {
  isScopeDenied,
  pluginsBehind,
  type LiveResourceGrant,
  type LiveResourceUnavailable
} from './live-resource-grants'
import { refuseProvider } from './live-resource-provider-call'
import { LIVE_RESOURCE_READ_TTL_MS } from './plugin-live-resources'
import { SERVICE_RESTART_DELAYS_MS } from './plugin-service-backoff'

/** A burst of changes becomes one read. */
export const LIVE_READ_MIN_GAP_MS = 100
/** The soonest the host asks again because the provider said that its data goes stale. */
export const LIVE_READ_STALE_FLOOR_MS = 5_000

type SharedLiveResourcePorts = {
  read: (grant: LiveResourceGrant, held: ResourceView | null) => Promise<LiveResourceOpenResult>
  onChange: () => void
  onEnd: (reason: ResourceCloseReason) => void
  onClose: () => void
}

/** Keeps one view of one resource current for every reader with the same rights to it. */
export class SharedLiveResource {
  readonly changes = new LiveResourceChanges()
  /** True until a reloaded plugin's first answer. Nothing from before the reload goes out. */
  isRebinding = false
  private readonly opening = Promise.withResolvers<LiveResourceUnavailable | null>()
  /** Settles after the first read: null once there is a view, or once this closed without one. */
  readonly opened = this.opening.promise
  private reading: symbol | null = null
  private timer?: ReturnType<typeof setTimeout>
  private startedAt = 0
  private dueAt = 0
  private failures = 0
  private hasSignal = false
  private signalledAt = 0
  private isInterrupted = false
  private isClosed = false

  constructor(
    public grant: LiveResourceGrant,
    private readonly ports: SharedLiveResourcePorts
  ) {
    void this.read()
  }

  /** The provider committed a change. One that lands during a read is picked up by the next. */
  signal(): void {
    if (!this.hasSignal) {
      this.hasSignal = true
      this.signalledAt = Date.now()
    }
    this.plan()
  }

  /** Continues the view under the current plugins, whose rights the caller has just checked. */
  rebind(grant: LiveResourceGrant): void {
    const before = pluginsBehind(this.grant)
    const isReloaded = pluginsBehind(grant).some(
      ({ generation }, index) => generation !== before[index]?.generation
    )
    this.grant = grant
    if (this.isClosed || !(isReloaded || this.isInterrupted)) {
      return
    }
    this.isRebinding ||= isReloaded
    this.isInterrupted = false
    this.failures = 0
    void this.read()
  }

  close(): void {
    this.isClosed = true
    this.reading = null
    clearTimeout(this.timer)
    this.opening.resolve(null)
    this.ports.onClose()
  }

  private async read(): Promise<void> {
    clearTimeout(this.timer)
    const attempt = Symbol('read')
    this.reading = attempt
    this.hasSignal = false
    this.startedAt = Date.now()
    let result: LiveResourceOpenResult | null = null
    let refusal: unknown
    try {
      result = await this.ports.read(this.grant, this.changes.view)
    } catch (error) {
      refusal = error
    }
    // A reload or the last release came first, so this answer belongs to nobody.
    if (this.reading !== attempt) {
      return
    }
    this.reading = null
    if (!result) {
      this.interrupt(refusal)
    } else if (result.status === 'open') {
      this.accept(result.frame)
    } else if (this.changes.view && result.reason === 'missing') {
      this.end('missing')
    } else {
      this.fail(result)
    }
    this.plan()
  }

  private accept(frame: ResourceSnapshot | ResourceChange): void {
    const problem = this.changes.accept(frame)
    if (problem) {
      this.fail(refuseProvider(this.grant, problem))
      return
    }
    const { expiresAt, freshness } = frame
    const now = Date.now()
    // The sources of a derived view renew themselves, so it only drops one that couldn't.
    const lead = this.grant.sources ? SOURCE_EXPIRY_MARGIN_MS : LIVE_RESOURCE_READ_TTL_MS / 2
    const staleAt = freshness.staleAt ?? Infinity
    const isLongStale = this.grant.sources && staleAt <= now
    this.dueAt = Math.max(
      Math.min(expiresAt - lead, isLongStale ? Infinity : staleAt),
      now + LIVE_READ_STALE_FLOOR_MS
    )
    this.failures = 0
    this.isInterrupted = false
    this.isRebinding = false
    this.opening.resolve(null)
    this.ports.onChange()
  }

  /** Keeps showing the last view as stale, and asks again after a growing delay. */
  private fail(result: LiveResourceUnavailable): void {
    if (!this.changes.view) {
      this.isClosed = true
      this.opening.resolve(result)
      return
    }
    this.isRebinding = false
    this.retryLater()
    this.changes.markUnreachable()
    this.ports.onChange()
  }

  /** The host stopped this read, not the provider, so the view isn't stale. */
  private interrupt(error: unknown): void {
    if (!this.changes.view) {
      this.isClosed = true
      this.opening.reject(error)
    } else if (isScopeDenied(error)) {
      this.end('revoked')
    } else {
      this.isInterrupted = true
      this.retryLater()
    }
  }

  private retryLater(): void {
    const slowest = SERVICE_RESTART_DELAYS_MS.length - 1
    this.dueAt = Date.now() + SERVICE_RESTART_DELAYS_MS[Math.min(this.failures, slowest)]
    this.failures += 1
  }

  private end(reason: ResourceCloseReason): void {
    this.close()
    this.ports.onEnd(reason)
  }

  private plan(): void {
    if (this.isClosed || this.reading) {
      return
    }
    clearTimeout(this.timer)
    const expiresAt = this.changes.view?.expiresAt ?? Infinity
    // A failing provider can't use change signals to skip its backoff.
    // One commit can reach the sources of a derived view one after the other.
    const gapFrom = this.grant.sources ? Math.max(this.startedAt, this.signalledAt) : this.startedAt
    const readAt = this.hasSignal && !this.failures ? gapFrom + LIVE_READ_MIN_GAP_MS : this.dueAt
    this.timer = setTimeout(
      () => {
        if (Date.now() >= expiresAt) {
          this.end('expired')
        } else {
          void this.read()
        }
      },
      Math.max(0, Math.min(readAt, expiresAt) - Date.now())
    )
    this.timer.unref()
  }
}
