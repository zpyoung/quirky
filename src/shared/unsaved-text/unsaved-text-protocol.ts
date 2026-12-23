// What a host and its open windows exchange about unsaved editor text before a revert.

import { z } from 'zod'

export const UNSAVED_TEXT_WAIT_MS = 3_000
export const UNSAVED_TEXT_HOLD_MS = 10_000
export const UNSAVED_TEXT_MAX_FILE_BYTES = 5 * 1024 * 1024
// Why: a host closes a socket that sends over 1 MiB; escaping grows a UTF-16 unit to 6 bytes at most.
export const UNSAVED_TEXT_CHUNK_UNITS = 100_000
export const UNSAVED_TEXT_MAX_ENTRIES = 500

const UnsavedTextUpdateSchema = z.object({
  /** Which `updateText` chunks hold the new text. */
  index: z.number().int().nonnegative(),
  path: z.string(),
  /** Disk baseline signature of the text the buffer must still hold. */
  expectedSignature: z.string(),
  /** Signatures of what the host replaced and wrote; absent unless disk still holds what it wrote. */
  diskBefore: z.string().optional(),
  diskAfter: z.string().optional()
})
export type UnsavedTextUpdate = z.infer<typeof UnsavedTextUpdateSchema>

export const UnsavedTextEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('requested'), requestId: z.string(), workspaceId: z.string() }),
  z.object({
    type: z.literal('updateText'),
    requestId: z.string(),
    index: z.number().int().nonnegative(),
    chunk: z.string()
  }),
  z.object({
    type: z.literal('released'),
    requestId: z.string(),
    updates: z.array(UnsavedTextUpdateSchema)
  }),
  z.object({ type: z.literal('end') })
])
export type UnsavedTextEvent = z.infer<typeof UnsavedTextEventSchema>

/** A client's own spelling of an unsaved file, and the requested path that names the same file. */
export type UnsavedTextOpenFile = { openPath: string; path: string }
export type UnsavedTextOpenFilesResult = {
  accepted: boolean
  files: UnsavedTextOpenFile[]
  /** The asked folders that may share files with the workspace; absent from an older host. */
  overlapping?: string[]
}
export type UnsavedTextAnswerResult = { accepted: boolean }

/** Splits items so each batch stays within one message. */
export function batchUnsavedTextItems<T>(items: readonly T[], unitsOf: (item: T) => number): T[][] {
  const batches: T[][] = []
  let batch: T[] = []
  let units = 0
  for (const item of items) {
    const size = unitsOf(item)
    if (
      batch.length > 0 &&
      (units + size > UNSAVED_TEXT_CHUNK_UNITS || batch.length >= UNSAVED_TEXT_MAX_ENTRIES)
    ) {
      batches.push(batch)
      batch = []
      units = 0
    }
    batch.push(item)
    units += size
  }
  if (batch.length > 0) {
    batches.push(batch)
  }
  return batches
}

export function chunkUnsavedText(text: string): string[] {
  const chunks: string[] = []
  for (let offset = 0; offset === 0 || offset < text.length; offset += UNSAVED_TEXT_CHUNK_UNITS) {
    chunks.push(text.slice(offset, offset + UNSAVED_TEXT_CHUNK_UNITS))
  }
  return chunks
}
