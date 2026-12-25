import type { SourceAnswer } from './derived-live-resource'
import {
  grantedSources,
  type GrantedLiveResourceSource,
  type LiveResourceGrant
} from './live-resource-grants'
import type { LiveResourceSubscription, SubscribeResult } from './plugin-live-subscriptions'
import { SERVICE_RESTART_DELAYS_MS } from './plugin-service-backoff'

/** How long a derived view waits for a source that is opening. After that it goes on without it. */
export const SOURCE_WAIT_MS = 3_000

type OpenSource = (
  source: GrantedLiveResourceSource,
  onReady: () => void,
  signal: AbortSignal
) => Promise<SubscribeResult>

type HeldSource = {
  attempt: AbortController
  subscription: LiveResourceSubscription | null
  /** Why there is no data. Null while the first answer is still due. */
  gap: 'missing' | 'unavailable' | null
  failures: number
  /** False once it kept the view waiting for too long. */
  isAwaited: boolean
  retry?: ReturnType<typeof setTimeout>
}

/** The subscriptions behind one derived view. They live exactly as long as it does. */
export class DerivedLiveSources {
  private readonly held = new Map<string, HeldSource>()
  private grant: LiveResourceGrant | null = null
  private wake: (() => void) | null = null
  /** Tells the read that is waiting from one that a newer read replaced. */
  private settling: symbol | null = null
  private isClosed = false

  constructor(
    private readonly open: OpenSource,
    private readonly onChange: () => void
  ) {}

  /** Every source's newest view, all taken at the same moment. */
  async read(grant: LiveResourceGrant): Promise<ReadonlyMap<string, SourceAnswer>> {
    if (grant !== this.grant) {
      // A plugin changed, which can be what a failing source was waiting for.
      this.grant = grant
      this.held.forEach((source, id) => source.gap && this.drop(id, source))
    }
    for (const source of grantedSources(grant)) {
      if (!this.held.has(source.id) && !this.isClosed) {
        this.start(source, { gap: null, failures: 0 })
      }
    }
    await this.settle()
    return new Map([...this.held].map(([id, source]) => [id, answerOf(source)]))
  }

  close(): void {
    this.isClosed = true
    this.held.forEach((source, id) => this.drop(id, source))
    this.wake?.()
  }

  private start(
    source: GrantedLiveResourceSource,
    { gap, failures }: Pick<HeldSource, 'gap' | 'failures'>
  ): void {
    const attempt = new AbortController()
    const { signal } = attempt
    const held: HeldSource = {
      attempt,
      subscription: null,
      gap,
      failures,
      isAwaited: failures === 0
    }
    this.held.set(source.id, held)
    const onReady = () => {
      const ending = held.subscription?.takeEnding()
      if (ending) {
        this.miss(source, held, ending.reason === 'missing' ? 'missing' : 'unavailable')
      } else {
        this.changed()
      }
    }
    this.open(source, onReady, signal).then(
      (result) => {
        if (signal.aborted) {
          return
        }
        if (result.status !== 'subscribed') {
          this.miss(source, held, result.reason === 'missing' ? 'missing' : 'unavailable')
          return
        }
        Object.assign(held, { subscription: result.subscription, gap: null, failures: 0 })
        held.isAwaited = true
        onReady()
      },
      () => {
        if (!signal.aborted) {
          this.miss(source, held, 'unavailable')
        }
      }
    )
  }

  /** The view goes on without it, and it is opened again after a growing delay. */
  private miss(
    source: GrantedLiveResourceSource,
    held: HeldSource,
    gap: 'missing' | 'unavailable'
  ): void {
    const isNews = held.gap !== gap
    const { failures } = held
    held.attempt.abort()
    held.subscription = null
    held.gap = gap
    const delay = SERVICE_RESTART_DELAYS_MS[failures] ?? SERVICE_RESTART_DELAYS_MS[2]
    held.retry = setTimeout(() => this.start(source, { gap, failures: failures + 1 }), delay)
    held.retry.unref()
    if (isNews) {
      this.changed()
    }
  }

  private drop(id: string, { attempt, retry }: HeldSource): void {
    this.held.delete(id)
    clearTimeout(retry)
    attempt.abort()
  }

  private changed(): void {
    if (this.settling) {
      this.wake?.()
    } else {
      this.onChange()
    }
  }

  private async settle(): Promise<void> {
    const until = Date.now() + SOURCE_WAIT_MS
    const turn = Symbol('settle')
    this.settling = turn
    this.wake?.()
    while (this.settling === turn && this.pending().length > 0 && Date.now() < until) {
      await this.nextChange(until)
    }
    if (this.settling === turn) {
      this.pending().forEach((source) => (source.isAwaited = false))
      this.settling = null
    }
  }

  private pending(): HeldSource[] {
    return [...this.held.values()].filter(
      ({ isAwaited, gap, subscription }) => isAwaited && !gap && !subscription?.view()
    )
  }

  private nextChange(until: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        if (this.wake === wake) {
          this.wake = null
        }
        resolve()
      }
      const timer = setTimeout(wake, until - Date.now())
      timer.unref()
      this.wake = wake
    })
  }
}

function answerOf({ subscription, gap }: HeldSource): SourceAnswer {
  return subscription?.view() ?? gap ?? 'unavailable'
}
