import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import { resolveJournalResume } from '../../../../../src/main/native-chat/agent-session-journal/journal-cursor'
import {
  RETAINED_CHANGES,
  type FrameCodec,
  type FrameSource,
  type FrameTarget,
  type ProjectFrames
} from './frame-codec.ts'
import type { ProjectionChange, RunProjection } from './run-projection.ts'
import { emptyView, type RunDetail, type ViewCursor } from './subscription-arm.ts'

type RecordFrame = {
  epoch: string
  sequence: number
  /** Null for a snapshot, else the sequence this frame builds on. */
  base: number | null
  runs: ExportedRunSummary[]
  /** Absent when the inspected run did not change. */
  detail?: RunDetail | null
}

class ChangedRecordFrames implements ProjectFrames {
  #changes: { sequence: number; runId: string }[] = []

  constructor(private readonly projection: RunProjection) {}

  open(selectedRunId: string, cursor: ViewCursor | null): FrameSource {
    let base = cursor && this.#resumes(cursor) ? cursor.sequence : null
    return {
      next: () => {
        const { epoch, sequence } = this.projection
        if (base === sequence) {
          return null
        }
        const frame =
          base !== null && this.#resumes({ epoch, sequence: base })
            ? this.#delta(base, selectedRunId)
            : this.#snapshot(selectedRunId)
        base = sequence
        return JSON.stringify(frame)
      },
      queued: () => 0,
      close() {}
    }
  }

  changed(change: ProjectionChange): void {
    this.#changes.push({ sequence: change.sequence, runId: change.runId })
    if (this.#changes.length > RETAINED_CHANGES * 2) {
      this.#changes = this.#changes.slice(-RETAINED_CHANGES)
    }
  }

  expireCursors(): void {
    this.#changes = []
  }

  #resumes(cursor: ViewCursor): boolean {
    const { epoch, sequence } = this.projection
    return resolveJournalResume(
      {
        epoch,
        lastSequence: sequence,
        oldestSequence: this.#changes[0]?.sequence ?? sequence + 1
      },
      cursor
    ).ok
  }

  #snapshot(selectedRunId: string): RecordFrame {
    const { epoch, sequence } = this.projection
    const { runs, detail } = this.projection.view(selectedRunId)
    return { epoch, sequence, base: null, runs: Object.values(runs), detail }
  }

  #delta(base: number, selectedRunId: string): RecordFrame {
    const { epoch, sequence } = this.projection
    const changed = new Set<string>()
    for (let index = this.#changes.length - 1; index >= 0; index -= 1) {
      const change = this.#changes[index]
      if (change.sequence <= base) {
        break
      }
      changed.add(change.runId)
    }
    return {
      epoch,
      sequence,
      base,
      runs: this.projection.summaries(changed),
      ...(changed.has(selectedRunId) ? { detail: this.projection.detail(selectedRunId) } : {})
    }
  }
}

function recordTarget(): FrameTarget {
  let view = emptyView()
  let cursor: ViewCursor | null = null
  return {
    receive(payload) {
      const frame: RecordFrame = JSON.parse(payload)
      if (
        frame.base !== null &&
        (cursor?.epoch !== frame.epoch || cursor.sequence !== frame.base)
      ) {
        throw new Error('frame_base_mismatch')
      }
      const runs = frame.base === null ? {} : { ...view.runs }
      for (const run of frame.runs) {
        runs[run.runId] = run
      }
      view = { runs, detail: frame.detail === undefined ? view.detail : frame.detail }
      cursor = { epoch: frame.epoch, sequence: frame.sequence }
      return frame.sequence
    },
    cursor: () => cursor,
    view: () => view
  }
}

/** Sends each changed run whole. A snapshot is the same frame without a base. */
export const changedRecordCodec: FrameCodec = {
  queueLimit: 0,
  project: (projection) => new ChangedRecordFrames(projection),
  target: recordTarget
}
