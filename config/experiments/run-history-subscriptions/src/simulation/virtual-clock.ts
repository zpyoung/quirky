type ScheduledEvent = { at: number; order: number; run: () => void }

/** Replays a timeline without waiting, so frames, bytes and coalescing repeat exactly. */
export class VirtualClock {
  now = 0
  #order = 0
  #events: ScheduledEvent[] = []

  schedule(at: number, run: () => void): void {
    this.#order += 1
    const event = { at, order: this.#order, run }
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
  }

  delay(durationMs: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.schedule(this.now + durationMs, resolve)
    return promise
  }

  async run(afterEvent: () => void): Promise<void> {
    // Work already started may still be about to schedule its first event.
    await settle()
    for (let event = this.#events.pop(); event; event = this.#events.pop()) {
      this.now = event.at
      event.run()
      await settle()
      afterEvent()
    }
  }
}

/** Lets every continuation of the last event finish before time moves. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
