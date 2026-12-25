export type OutputTail = {
  push(chunk: string): void
  snapshot(): TailSnapshot
}

export type TailSnapshot = { text: string; droppedBytes: number; droppedLines: number }

export type CreateOutputTail = () => OutputTail

/** The last whole lines that fit, as a gate log preview would keep. */
export const TAIL_LIMITS = { maxBytes: 64 * 1024, maxLines: 500 }
