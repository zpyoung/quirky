import type { ObserverLink } from '../arms/subscription-arm.ts'
import type { VirtualClock } from './virtual-clock.ts'

export type LinkProfile = {
  roundTripMs: number
  downlinkBytesPerMs: number
  /** How long the reader is busy before it shows each update. */
  readDelayMs: number
}

export type LinkMeter = {
  downloaded(payload: string, bytes: number): void
  uploaded(bytes: number): void
  rendered(sequence: number, computeMs: number): void
  sentAfterClose(): void
}

export class SimulatedLink implements ObserverLink {
  #open = true
  #computeMs = 0

  constructor(
    private readonly clock: VirtualClock,
    private readonly profile: LinkProfile,
    private readonly meter: LinkMeter
  ) {}

  get open(): boolean {
    return this.#open
  }

  close(): void {
    this.#open = false
  }

  async transmit(payload: string): Promise<boolean> {
    if (!this.#open) {
      this.meter.sentAfterClose()
      return false
    }
    const bytes = Buffer.byteLength(payload)
    this.meter.downloaded(payload, bytes)
    return this.wait(this.profile.roundTripMs / 2 + bytes / this.profile.downlinkBytesPerMs)
  }

  async request(body: string, answer: () => string): Promise<string | null> {
    if (!this.#open) {
      this.meter.sentAfterClose()
      return null
    }
    this.meter.uploaded(Buffer.byteLength(body))
    if (!(await this.wait(this.profile.roundTripMs / 2))) {
      return null
    }
    const payload = this.work(answer)
    return (await this.transmit(payload)) ? payload : null
  }

  async call(body: string, answer: () => Promise<string>): Promise<string | null> {
    if (!this.#open) {
      this.meter.sentAfterClose()
      return null
    }
    this.meter.uploaded(Buffer.byteLength(body))
    if (!(await this.wait(this.profile.roundTripMs / 2))) {
      return null
    }
    const payload = await answer()
    // The host finds the connection gone and sends nothing.
    return this.#open && (await this.transmit(payload)) ? payload : null
  }

  async render(apply: () => number): Promise<boolean> {
    if (!(await this.wait(this.profile.readDelayMs))) {
      return false
    }
    const sequence = this.work(apply)
    this.meter.rendered(sequence, this.#computeMs)
    this.#computeMs = 0
    return true
  }

  acknowledge(): Promise<boolean> {
    return this.wait(this.profile.roundTripMs / 2)
  }

  async wait(durationMs: number): Promise<boolean> {
    if (!this.#open) {
      return false
    }
    await this.clock.delay(durationMs)
    return this.#open
  }

  work<T>(operation: () => T): T {
    const started = performance.now()
    const result = operation()
    this.spend(performance.now() - started)
    return result
  }

  spend(computeMs: number): void {
    this.#computeMs += computeMs
  }
}
