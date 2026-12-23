import { z } from 'zod'
import {
  UNSAVED_TEXT_CHUNK_UNITS,
  UNSAVED_TEXT_MAX_ENTRIES
} from '../unsaved-text/unsaved-text-protocol'

const ReporterId = z.string().min(1).max(128)
const RequestId = z.string().min(1).max(128)
const FilePath = z.string().min(1).max(4096)

export const UnsavedTextSubscribeParams = z.object({ reporterId: ReporterId })

export const UnsavedTextOpenFilesParams = z.object({
  requestId: RequestId,
  reporterId: ReporterId,
  paths: z.array(FilePath).max(UNSAVED_TEXT_MAX_ENTRIES),
  /** Folders of this window's unsaved combined diffs; the reply names those sharing files. */
  folders: z.array(FilePath).max(UNSAVED_TEXT_MAX_ENTRIES).optional()
})

export const UnsavedTextAnswerParams = z.object({
  requestId: RequestId,
  reporterId: ReporterId,
  /** `entry` tells apart two buffers of one path; its chunks arrive in order. */
  texts: z
    .array(
      z.object({
        path: FilePath,
        entry: z.number().int().nonnegative(),
        chunk: z.string().max(UNSAVED_TEXT_CHUNK_UNITS)
      })
    )
    .max(UNSAVED_TEXT_MAX_ENTRIES),
  /** Requested paths this window holds unsaved but cannot hand over. */
  unavailable: z.array(FilePath).max(UNSAVED_TEXT_MAX_ENTRIES),
  /** The window holds an edit that a change to any file of the workspace could drop. */
  allUnavailable: z.boolean().optional(),
  done: z.boolean()
})
