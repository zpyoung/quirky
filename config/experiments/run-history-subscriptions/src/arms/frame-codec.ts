import type { ProjectionChange, RunProjection } from './run-projection.ts'
import type { RunView, ViewCursor } from './subscription-arm.ts'

/** Changes kept for resuming observers. An older cursor takes a snapshot. */
export const RETAINED_CHANGES = 512

/** Host side of one connection. */
export type FrameSource = {
  /** The next frame, or null when the observer is current. */
  next(): string | null
  queued(): number
  close(): void
}

/** Host side of one project, shared by its connections. */
export type ProjectFrames = {
  open(selectedRunId: string, cursor: ViewCursor | null): FrameSource
  changed(change: ProjectionChange): void
  expireCursors(): void
}

/** Observer side. It outlives a connection. */
export type FrameTarget = {
  /** Applies one frame and returns the sequence now shown. */
  receive(payload: string): number
  cursor(): ViewCursor | null
  view(): RunView
}

export type FrameCodec = {
  /** Pending items one connection may hold beyond the shared projection. */
  queueLimit: number
  project(projection: RunProjection): ProjectFrames
  target(): FrameTarget
}
