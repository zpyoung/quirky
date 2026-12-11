// Keep frames in bounded in-memory lanes until the native socket buffer drains.
// Overflow closes the connection for resync rather than dropping frames silently.

/** Which hard bound tripped, plus the backlog held when it did. */
export type WsOutboundOverflowEvidence = {
  cap: 'maxQueuedBytes' | 'maxQueuedFrames' | 'maxFrameBytes' | 'claimQueuedBytes' | 'sendFailed'
  queuedBytes: number
  queuedFrames: number
  maxQueuedBytes: number
  maxQueuedFrames: number
  maxFrameBytes: number
}

export type WsOutboundBackpressureQueueOptions<TFrame> = {
  /** Send a frame on the wire. Called only when under the soft cap. */
  send: (frame: TFrame) => void
  /** Serialized byte length of a frame, for cap accounting. */
  byteLengthOf: (frame: TFrame) => number
  /** Current ws.bufferedAmount in bytes. */
  getBufferedAmount: () => number
  /** True when the socket can still accept sends (OPEN and keyed). */
  isWritable: () => boolean
  /** Optional process-wide native-buffer admission check. */
  canSend?: (frameBytes: number, alreadyRetained: boolean) => boolean
  /**
   * Called once when queued bytes exceed maxQueuedBytes — the link is wedged.
   * The caller should tear the connection down so a fresh subscription can
   * replay an authoritative snapshot. The queue drops its backlog afterward.
   * Receives the backlog measured before that drop, so callers can report it.
   */
  onOverflow: (evidence: WsOutboundOverflowEvidence) => void
  /** Soft cap: stop draining onto the wire while bufferedAmount is above this. */
  softCapBytes?: number
  /** Hard cap on bytes held in this queue before onOverflow fires. */
  maxQueuedBytes?: number
  /** Hard cap for one frame, including the direct-send fast path. */
  maxFrameBytes?: number
  /** Hard cap on frames so zero/tiny-frame floods cannot bypass the byte cap. */
  maxQueuedFrames?: number
  /** Poll interval used to re-check bufferedAmount while parked. */
  drainPollMs?: number
  /** Maximum frames handed to the native socket in one event-loop turn. */
  maxDrainFramesPerTurn?: number
  /** Process-wide admission for frames retained in this JavaScript queue. */
  claimQueuedBytes?: (bytes: number) => (() => void) | null
  /** Injectable scheduler for deterministic tests. */
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export type WsOutboundQueuePriority = 'high' | 'normal'

export type WsOutboundBackpressureQueue<TFrame> = {
  /** Queue-or-send a frame, preserving order within its priority lane. */
  enqueue: (frame: TFrame, priority?: WsOutboundQueuePriority) => boolean
  /** Queue-or-send a frame and allow its owner to cancel it before wire delivery. */
  enqueueCancelable: (frame: TFrame, priority?: WsOutboundQueuePriority) => WsOutboundEnqueueResult
  /** True when nothing is parked and the wire has room, so enqueue would send this size directly. */
  isIdle: (frameBytes: number) => boolean
  /** Bytes currently held (not yet handed to the wire). */
  queuedBytes: () => number
  evidence: () => { queuedBytes: number; queuedFrames: number; storageSlots: number }
  /** Drop the backlog and stop the drain timer (call on close). */
  dispose: () => void
}

export type WsOutboundEnqueueResult = {
  accepted: boolean
  queued: boolean
  cancel: () => boolean
}

const DEFAULT_SOFT_CAP_BYTES = 8 * 1024 * 1024
// Why: tolerate a large transient burst (e.g. a build log spike) before
// declaring the link dead; 64 MiB is ~8x the soft cap yet still bounds RSS.
const DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_QUEUED_FRAMES = 4_096
const DEFAULT_DRAIN_POLL_MS = 25
const QUEUE_COMPACTION_HEAD_THRESHOLD = 64

export function createWsOutboundBackpressureQueue<TFrame>(
  options: WsOutboundBackpressureQueueOptions<TFrame>
): WsOutboundBackpressureQueue<TFrame> {
  const softCapBytes = options.softCapBytes ?? DEFAULT_SOFT_CAP_BYTES
  const maxQueuedBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES
  const maxFrameBytes = options.maxFrameBytes ?? maxQueuedBytes
  const maxQueuedFrames = options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES
  const drainPollMs = options.drainPollMs ?? DEFAULT_DRAIN_POLL_MS
  const configuredDrainFramesPerTurn = options.maxDrainFramesPerTurn
  const maxDrainFramesPerTurn =
    typeof configuredDrainFramesPerTurn === 'number' &&
    Number.isSafeInteger(configuredDrainFramesPerTurn) &&
    configuredDrainFramesPerTurn > 0
      ? configuredDrainFramesPerTurn
      : Number.POSITIVE_INFINITY
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms))
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer))

  // Why: a ws without a numeric bufferedAmount (some mocks/transports) must not
  // strand frames in the queue forever; treat unknown backpressure as "clear".
  const bufferedAmount = (): number => {
    const value = options.getBufferedAmount()
    return Number.isFinite(value) ? value : 0
  }

  type QueueEntry = {
    frame: TFrame | null
    bytes: number
    releaseQueuedBytes: () => void
    retained: boolean
  }

  type Lane = { entries: (QueueEntry | undefined)[]; head: number; count: number }
  const normal: Lane = { entries: [], head: 0, count: 0 }
  let high: Lane | undefined
  let queued = 0
  let queuedFrames = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let overflowed = false
  let disposed = false

  const stopTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
  }

  const clearLane = (lane: Lane): void => {
    for (let index = lane.head; index < lane.entries.length; index++) {
      const entry = lane.entries[index]
      if (entry?.retained) {
        entry.retained = false
        entry.frame = null
        entry.releaseQueuedBytes()
      }
    }
    lane.entries.length = 0
    lane.head = 0
    lane.count = 0
  }

  const dropBacklog = (): void => {
    clearLane(normal)
    if (high) {
      clearLane(high)
    }
    queued = 0
    queuedFrames = 0
    stopTimer()
  }

  const failOverflow = (cap: WsOutboundOverflowEvidence['cap']): void => {
    if (disposed || overflowed) {
      return
    }
    overflowed = true
    // Snapshot before dropBacklog() zeroes the counters.
    const evidence: WsOutboundOverflowEvidence = {
      cap,
      queuedBytes: queued,
      queuedFrames,
      maxQueuedBytes,
      maxQueuedFrames,
      maxFrameBytes
    }
    dropBacklog()
    options.onOverflow(evidence)
  }

  const sendFrame = (frame: TFrame): boolean => {
    try {
      options.send(frame)
      return true
    } catch {
      failOverflow('sendFailed')
      return false
    }
  }

  const compactLane = (lane: Lane): void => {
    if (lane.count === 0) {
      lane.entries.length = 0
      lane.head = 0
      return
    }
    while (!lane.entries[lane.head]) {
      lane.head += 1
    }
    if (lane.head >= QUEUE_COMPACTION_HEAD_THRESHOLD) {
      lane.entries.splice(0, lane.head)
      lane.head = 0
    }
  }

  const releaseEntry = (entry: QueueEntry): boolean => {
    if (!entry.retained) {
      return false
    }
    entry.retained = false
    entry.frame = null
    queued -= entry.bytes
    queuedFrames -= 1
    entry.releaseQueuedBytes()
    return true
  }

  const cancelEntry = (entry: QueueEntry, lane: Lane): boolean => {
    if (!releaseEntry(entry)) {
      return false
    }
    lane.entries[lane.entries.indexOf(entry, lane.head)] = undefined
    while (lane.entries.length > lane.head && !lane.entries.at(-1)) {
      lane.entries.pop()
    }
    lane.count -= 1
    compactLane(lane)
    if (queuedFrames === 0) {
      stopTimer()
    }
    return true
  }

  // Drain as many queued frames as the wire will take without crossing the
  // soft cap; re-arm the poll timer if frames remain.
  const drain = (): void => {
    timer = null
    if (disposed || overflowed) {
      return
    }
    if (!options.isWritable()) {
      // Socket went away mid-park; let the transport's own close path clean up.
      dropBacklog()
      return
    }
    let drainedFrames = 0
    while (!disposed && !overflowed && queuedFrames > 0 && drainedFrames < maxDrainFramesPerTurn) {
      if (bufferedAmount() > softCapBytes) {
        break
      }
      const lane = high?.count ? high : normal
      const entry = lane.entries[lane.head]!
      if (options.canSend?.(entry.bytes, true) === false) {
        break
      }
      lane.entries[lane.head++] = undefined
      lane.count -= 1
      const frame = entry.frame!
      releaseEntry(entry)
      compactLane(lane)
      if (!sendFrame(frame)) {
        return
      }
      drainedFrames += 1
    }
    if (!disposed && !overflowed && queuedFrames > 0 && timer === null) {
      timer = setTimer(drain, drainedFrames >= maxDrainFramesPerTurn ? 0 : drainPollMs)
    } else if (queuedFrames === 0) {
      stopTimer()
    }
  }

  const canSendImmediately = (bytes: number): boolean =>
    options.isWritable() &&
    bufferedAmount() <= softCapBytes &&
    (options.canSend?.(bytes, false) ?? true)
  const isIdle = (bytes: number): boolean => queuedFrames === 0 && canSendImmediately(bytes)

  const enqueueCancelable = (
    frame: TFrame,
    priority: WsOutboundQueuePriority = 'normal'
  ): WsOutboundEnqueueResult => {
    if (disposed || overflowed) {
      return { accepted: false, queued: false, cancel: () => false }
    }
    const bytes = options.byteLengthOf(frame)
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > maxFrameBytes) {
      failOverflow('maxFrameBytes')
      return { accepted: false, queued: false, cancel: () => false }
    }
    if ((priority === 'high' ? !high?.count : queuedFrames === 0) && canSendImmediately(bytes)) {
      return {
        accepted: sendFrame(frame),
        queued: false,
        cancel: () => false
      }
    }
    const queuedBytesClaim = options.claimQueuedBytes?.(bytes)
    if (options.claimQueuedBytes && !queuedBytesClaim) {
      failOverflow('claimQueuedBytes')
      return { accepted: false, queued: false, cancel: () => false }
    }
    const entry: QueueEntry = {
      frame,
      bytes,
      releaseQueuedBytes: queuedBytesClaim ?? (() => undefined),
      retained: true
    }
    const lane = priority === 'high' ? (high ??= { entries: [], head: 0, count: 0 }) : normal
    lane.entries.push(entry)
    lane.count += 1
    queued += bytes
    queuedFrames += 1
    if (queued > maxQueuedBytes || queuedFrames > maxQueuedFrames) {
      failOverflow(queued > maxQueuedBytes ? 'maxQueuedBytes' : 'maxQueuedFrames')
      return { accepted: false, queued: false, cancel: () => false }
    }
    if (timer === null) {
      timer = setTimer(drain, drainPollMs)
    }
    return {
      accepted: true,
      queued: true,
      cancel: () => cancelEntry(entry, lane)
    }
  }

  return {
    enqueue(frame, priority): boolean {
      return enqueueCancelable(frame, priority).accepted
    },
    enqueueCancelable,
    isIdle,
    queuedBytes: () => queued,
    evidence: () => ({
      queuedBytes: queued,
      queuedFrames,
      storageSlots: normal.entries.length + (high?.entries.length ?? 0)
    }),
    dispose(): void {
      disposed = true
      dropBacklog()
    }
  }
}
