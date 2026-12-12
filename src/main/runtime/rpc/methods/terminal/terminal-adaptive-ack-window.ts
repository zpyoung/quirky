import {
  TERMINAL_MULTIPLEX_ACK_BATCH_BYTES,
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES,
  TERMINAL_STREAM_CHUNK_BYTES
} from '../../../../../shared/terminal-multiplex-flow-control'

const PROBE_WINDOW_BYTES = 64 * 1024
const PROBE_TIMEOUT_MS = 4_000
const MIN_PACED_RTT_MS = 40
const MAX_PACED_RATE_BYTES_PER_MS = (4 * 1024 * 1024) / 1_000
const RATE_SAMPLE_MS = 100
const MIN_RATE_SAMPLES = 3
const MAX_SAMPLE_AGE_MS = 60_000
// Leaves room for one more chunk, so holding the probe can never be what overflows the pending queue.
const PROBE_RELEASE_PENDING_BYTES =
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES - TERMINAL_STREAM_CHUNK_BYTES

/** Credit limits only. Output and acknowledgement sequences stay on the existing wire. */
export class AdaptiveTerminalAckWindow {
  private probeStartedAt: number | null = null
  private firstSentAt: number | null = null
  private lastAckAt: number | null = null
  private rttMs: number | null = null
  private rateBytesPerMs: number | null = null
  private rateSamples = 0
  private rateStartedAt: number | null = null
  private rateBytes = 0

  reset(): void {
    this.probeStartedAt = null
    this.firstSentAt = null
    this.lastAckAt = null
    this.rttMs = null
    this.resetRate()
  }

  private resetRate(): void {
    this.rateBytesPerMs = null
    this.rateSamples = 0
    this.rateStartedAt = null
    this.rateBytes = 0
  }

  windowBytes(now: number, legacyWindow: number): number {
    if (this.lastAckAt !== null && now - this.lastAckAt > MAX_SAMPLE_AGE_MS) {
      this.reset()
      this.probeStartedAt = now - PROBE_TIMEOUT_MS - 1
      return legacyWindow
    }
    if (this.rttMs === null) {
      this.probeStartedAt ??= now
      return now - this.probeStartedAt <= PROBE_TIMEOUT_MS ? PROBE_WINDOW_BYTES : legacyWindow
    }
    if (
      this.rttMs < MIN_PACED_RTT_MS ||
      this.rateSamples < MIN_RATE_SAMPLES ||
      this.rateBytesPerMs === null ||
      this.rateBytesPerMs >= MAX_PACED_RATE_BYTES_PER_MS
    ) {
      return legacyWindow
    }
    // One window's BDP plus room for the next ACK batch, never less than a full receive batch.
    const estimate = Math.ceil(this.rateBytesPerMs * this.rttMs * 2)
    return Math.min(legacyWindow, Math.max(TERMINAL_MULTIPLEX_ACK_BATCH_BYTES, estimate))
  }

  /** Ends the probe early when holding it would overflow the pending queue; true when it ended. */
  releaseProbeNearOverflow(now: number, pendingBytes: number): boolean {
    if (
      this.rttMs !== null ||
      pendingBytes < PROBE_RELEASE_PENDING_BYTES ||
      this.probeStartedAt === null ||
      now - this.probeStartedAt > PROBE_TIMEOUT_MS
    ) {
      return false
    }
    this.probeStartedAt = now - PROBE_TIMEOUT_MS - 1
    return true
  }

  recordSend(now: number, queuedBeforeSend: number): void {
    if (queuedBeforeSend === 0) {
      this.firstSentAt = now
    }
  }

  recordAck(now: number, bytes: number, queuedBeforeAck: number, windowLimited: boolean): void {
    const sentAt = this.firstSentAt
    this.firstSentAt = null
    this.lastAckAt = now
    if (sentAt !== null && queuedBeforeAck <= PROBE_WINDOW_BYTES) {
      const rtt = now - sentAt
      if (rtt > 0 && rtt <= PROBE_TIMEOUT_MS) {
        if (this.rttMs !== null && (rtt > this.rttMs * 2 || rtt < this.rttMs / 2)) {
          this.resetRate()
        }
        this.rttMs = rtt
      }
    }
    if (!windowLimited) {
      // An application that prints slowly does not measure transport bandwidth.
      this.rateStartedAt = null
      this.rateBytes = 0
      return
    }
    if (this.rateStartedAt === null) {
      this.rateStartedAt = now
      return
    }
    this.rateBytes += bytes
    const elapsed = now - this.rateStartedAt
    if (elapsed < RATE_SAMPLE_MS) {
      return
    }
    const rate = this.rateBytes / elapsed
    if (elapsed <= PROBE_TIMEOUT_MS) {
      this.rateBytesPerMs = this.rateBytesPerMs === null ? rate : (this.rateBytesPerMs + rate) / 2
      this.rateSamples++
    }
    this.rateStartedAt = now
    this.rateBytes = 0
  }
}
