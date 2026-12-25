import {
  PendingOps,
  applyImmutable,
  decoder,
  diffRevisions,
  encoder,
  opAt,
  type Decoder,
  type Op
} from '@earendil-works/chord/delta'
import { resolveJournalResume } from '../../../../../src/main/native-chat/agent-session-journal/journal-cursor'
import {
  RETAINED_CHANGES,
  type FrameCodec,
  type FrameSource,
  type FrameTarget,
  type ProjectFrames
} from './frame-codec.ts'
import type { ProjectionChange, RunProjection } from './run-projection.ts'
import { emptyView, type ViewCursor } from './subscription-arm.ts'

/** Chord's own overflow point. It exports the queue but not this number. */
const MAX_PENDING_OPS = 10_000

type OperationBatch = {
  sequence: number
  runId: string
  runs: Op[]
  /** Null when nobody inspected the run, so there was no earlier detail to diff against. */
  detail: Op[] | null
}

type DeltaFrame = {
  epoch: string
  sequence: number
  /** The first frame of a connection starts a new path dictionary. */
  opening: boolean
  ops: unknown[]
}

class ChordDeltaFrames implements ProjectFrames {
  #batches: OperationBatch[] = []
  readonly #open = new Set<(batch: OperationBatch) => void>()

  constructor(private readonly projection: RunProjection) {}

  open(selectedRunId: string, cursor: ViewCursor | null): FrameSource {
    const pending = new PendingOps()
    const encode = encoder()
    const push = (batch: OperationBatch) => {
      pending.push(batch.runs)
      if (batch.runId === selectedRunId && batch.detail) {
        pending.push(batch.detail)
      }
    }
    let sent: number | null = null
    let snapshotDue = true
    if (cursor && this.#resumes(cursor, selectedRunId)) {
      sent = cursor.sequence
      snapshotDue = false
      for (const batch of this.#batches) {
        if (batch.sequence > cursor.sequence) {
          push(batch)
        }
      }
    }
    let opening = true
    this.#open.add(push)
    return {
      next: () => {
        const { epoch, sequence } = this.projection
        if (sent === sequence) {
          return null
        }
        const batch = pending.take()
        const ops: readonly Op[] =
          snapshotDue || batch.kind === 'replace'
            ? [['r', this.projection.view(selectedRunId)]]
            : batch.ops
        const frame: DeltaFrame = { epoch, sequence, opening, ops: encode.encode(ops) }
        snapshotDue = false
        opening = false
        sent = sequence
        return JSON.stringify(frame)
      },
      queued: () => pending.size,
      close: () => {
        this.#open.delete(push)
      }
    }
  }

  changed(change: ProjectionChange): void {
    const runPath = ['runs', change.runId] as const
    const batch: OperationBatch = {
      sequence: change.sequence,
      runId: change.runId,
      runs: diffRevisions(change.before, change.after).map((op) => opAt(runPath, op)),
      detail: change.detailAfter
        ? diffRevisions(change.detailBefore, change.detailAfter).map((op) => opAt(['detail'], op))
        : null
    }
    this.#batches.push(batch)
    if (this.#batches.length > RETAINED_CHANGES * 2) {
      this.#batches = this.#batches.slice(-RETAINED_CHANGES)
    }
    for (const push of this.#open) {
      push(batch)
    }
  }

  expireCursors(): void {
    this.#batches = []
  }

  #resumes(cursor: ViewCursor, selectedRunId: string): boolean {
    const { epoch, sequence } = this.projection
    const resume = resolveJournalResume(
      {
        epoch,
        lastSequence: sequence,
        oldestSequence: this.#batches[0]?.sequence ?? sequence + 1
      },
      cursor
    )
    return (
      resume.ok &&
      this.#batches.every(
        (batch) =>
          batch.sequence <= resume.afterSequence ||
          batch.runId !== selectedRunId ||
          batch.detail !== null
      )
    )
  }
}

function deltaTarget(): FrameTarget {
  let view = emptyView()
  let cursor: ViewCursor | null = null
  let decode: Decoder = decoder()
  return {
    receive(payload) {
      const frame: DeltaFrame = JSON.parse(payload)
      if (frame.opening) {
        decode = decoder()
      }
      view = applyImmutable(view, decode.decode(frame.ops))
      cursor = { epoch: frame.epoch, sequence: frame.sequence }
      return frame.sequence
    },
    cursor: () => cursor,
    view: () => view
  }
}

/** Sends Chord operations. The cursor and the retained changes are still Quirky's. */
export const chordDeltaCodec: FrameCodec = {
  queueLimit: MAX_PENDING_OPS,
  project: (projection) => new ChordDeltaFrames(projection),
  target: deltaTarget
}
