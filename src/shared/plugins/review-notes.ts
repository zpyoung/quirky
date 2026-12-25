import { z } from 'zod'
import { snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'
import { sourceRelativePath } from './source-snapshots'

export const REVIEW_NOTE_LIMITS = {
  body: 8000,
  keys: 100,
  /** Notes one plugin may keep in one workspace. */
  notes: 100
} as const

const line = z.number().int().min(1).max(100_000_000)
/** The plugin's own name for a note. The same key in the same workspace is the same note. */
const key = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)

export const reviewNoteAddParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  key,
  path: sourceRelativePath.refine((path) => !/[\r\n]/.test(path)),
  lines: z
    .strictObject({ start: line, end: line })
    .refine(({ start, end }) => start <= end, 'empty line range'),
  body: z.string().trim().min(1).max(REVIEW_NOTE_LIMITS.body)
})
export const reviewNoteAddResult = z.strictObject({
  /** `already_added` leaves the note as it is, with whatever the user changed in it. */
  status: z.enum(['added', 'already_added', 'too_many_notes', 'unavailable'])
})
export const reviewNoteStatusParams = z.strictObject({
  projectKey: projectScope,
  workspaceId: snapshotWorkspaceId,
  keys: z.array(key).min(1).max(REVIEW_NOTE_LIMITS.keys)
})
/** Only notes this plugin added and the user kept. */
export const reviewNoteStatusResult = z.strictObject({
  notes: z
    .array(z.strictObject({ key, state: z.enum(['open', 'sent']) }))
    .max(REVIEW_NOTE_LIMITS.keys)
})

export type ReviewNoteAddParams = z.infer<typeof reviewNoteAddParams>
export type ReviewNoteAddResult = z.infer<typeof reviewNoteAddResult>
export type ReviewNoteStatusResult = z.infer<typeof reviewNoteStatusResult>
