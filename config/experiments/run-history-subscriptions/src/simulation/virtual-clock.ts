class ScheduledEvent {
  constructor(
    readonly at: number,
    readonly order: number,
    readonly run: () => void
  ) {}

  /** The app calls this on its timers. Nothing here keeps a process alive. */
  unref(): this {
    return this
  }
}

/** Replays a timeline without waiting, so frames, bytes and coalescing repeat exactly. */
export class VirtualClock {
  now = 0
  #order = 0
  #events: ScheduledEvent[] = []

  /** `startedAt` is what `Date.now` returns at time 0 while the clock is in control. */
  constructor(private readonly startedAt: number) {}

  /** Events that are still due, including timers that nobody cleared. */
  get pending(): number {
    return this.#events.length
  }

  schedule(at: number, run: () => void): ScheduledEvent {
    this.#order += 1
    const event = new ScheduledEvent(at, this.#order, run)
    let low = 0
    let high = this.#events.length
    // Kept latest first, so taking the next event is a pop.
    while (low < high) {
      const middle = (low + high) >>> 1
      const other = this.#events[middle]
      if (other.at > at || (other.at === at && other.order > event.order)) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    this.#events.splice(low, 0, event)
    return event
  }

  delay(durationMs: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.schedule(this.now + durationMs, resolve)
    return promise
  }

  /** Runs what is due by `until`. A long poll always schedules more, so there has to be an end. */
  async run(afterEvent: () => void, until: number): Promise<void> {
    // Work already started may still be about to schedule its first event.
    await settle()
    for (let event = this.#take(until); event; event = this.#take(until)) {
      this.now = event.at
      event.run()
      await settle()
      afterEvent()
    }
    this.now = until
  }

  /** The app's own timers and clock follow this one until `work` ends. */
  async control<T>(work: () => Promise<T>): Promise<T> {
    const { setTimeout, clearTimeout } = globalThis
    const { now } = Date
    Object.assign(globalThis, {
      setTimeout: (run: () => void, delayMs = 0) =>
        this.schedule(this.now + Math.max(0, delayMs), run),
      clearTimeout: (event?: ScheduledEvent) => this.#cancel(event)
    })
    Date.now = () => this.startedAt + Math.floor(this.now)
    try {
      return await work()
    } finally {
      Object.assign(globalThis, { setTimeout, clearTimeout })
      Date.now = now
    }
  }

  #take(until: number): ScheduledEvent | undefined {
    const next = this.#events.at(-1)
    return next && next.at <= until ? this.#events.pop() : undefined
  }

  #cancel(event: ScheduledEvent | undefined): void {
    const index = event ? this.#events.indexOf(event) : -1
    if (index !== -1) {
      this.#events.splice(index, 1)
    }
  }
}

/** Lets every continuation of the last event finish before time moves. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
