import { setImmediate as nextTurn } from 'node:timers/promises'
import type { FlowLimit } from './flow-contract'

/** Compressed facts and links of the modules one question reads. */
const SOURCE_BYTES = 16 * 1024 * 1024
const ELAPSED_MS = 8000
const TURN_MS = 25

export class FlowCancelled extends Error {
  constructor() {
    super('cancelled')
    this.name = 'FlowCancelled'
  }
}

export type FlowBudgetOptions = {
  signal?: AbortSignal
  now?: () => number
  elapsedMs?: number
  sourceBytes?: number
}

/** What one question may use. A limit that was reached is part of the answer. */
export class FlowBudget {
  readonly limits = new Set<FlowLimit>()
  private readonly now: () => number
  private readonly signal: AbortSignal | undefined
  private readonly deadline: number
  private bytes: number
  private turn: number

  constructor({
    signal,
    now = () => performance.now(),
    elapsedMs = ELAPSED_MS,
    sourceBytes = SOURCE_BYTES
  }: FlowBudgetOptions = {}) {
    this.signal = signal
    this.now = now
    this.turn = now()
    this.deadline = this.turn + elapsedMs
    this.bytes = sourceBytes
  }

  /** Whether another module may be read. */
  read(bytes: number): boolean {
    if (this.now() > this.deadline) {
      this.limits.add('time')
      return false
    }
    if (bytes > this.bytes) {
      this.limits.add('source_bytes')
      return false
    }
    this.bytes -= bytes
    return true
  }

  get spent(): boolean {
    return this.limits.has('time') || this.limits.has('source_bytes')
  }

  /** Lets other commands of the plugin run, and notices that time is up or nobody waits any more. */
  async breathe(): Promise<void> {
    if (this.now() - this.turn > TURN_MS) {
      await nextTurn()
      this.turn = this.now()
    }
    if (this.signal?.aborted) {
      throw new FlowCancelled()
    }
    if (this.now() > this.deadline) {
      this.limits.add('time')
    }
  }
}
