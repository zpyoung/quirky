import { z } from 'zod'
import { snapshotKey, snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'

export const FILE_REFERENCE_LIMITS = { references: 50, pathLength: 1024, workspaces: 500 } as const

export const fileItem = z.enum(['file', 'folder'])
const line = z.number().int().min(1).max(100_000_000)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const name = z.string().min(1).max(1024)
/** Checked against the workspace on disk, so a path that can't be in one is only `missing`. */
const path = z.string().min(1).max(FILE_REFERENCE_LIMITS.pathLength)
/** An item outside the project. Only the host that made it can tell which one it is. */
const handle = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(8192)

const workspacePlace = z.strictObject({
  kind: z.literal('workspace'),
  workspaceId: snapshotWorkspaceId,
  path
})
const place = z.discriminatedUnion('kind', [
  /** The same path in whichever checkout of the project has it. */
  z.strictObject({ kind: z.literal('project'), path }),
  workspacePlace,
  z.strictObject({ kind: z.literal('external'), handle })
])

export const fileReference = z
  .strictObject({
    place,
    /** What it was when it was saved. */
    item: fileItem.optional(),
    /** Whole lines. Without a digest, the host answers with the one they have now. */
    lines: z.strictObject({ start: line, end: line, digest: digest.optional() }).optional()
  })
  .refine(({ lines }) => !lines || lines.start <= lines.end, 'empty line range')
  .refine(({ place, lines }) => !lines || place.kind !== 'external', 'lines need a workspace')

export const fileReferenceInspection = z.strictObject({
  state: z.enum(['available', 'changed', 'missing', 'ambiguous', 'offline', 'unsupported']),
  reason: z
    .enum([
      /** The saved lines read differently now, or the file ends before them. */
      'lines',
      /** A folder stands where a file was, a file where a folder was, or another item took over. */
      'replaced',
      /** The path now leads out of the workspace. */
      'outside',
      /** The checkout itself is gone. */
      'workspace',
      /** The workspace is on another computer. */
      'remote',
      /** The file is too large to tell its lines apart. */
      'too_large',
      /** Its name says it may hold secrets, and a digest of a short line gives the line away. */
      'secret'
    ])
    .optional(),
  /** What is there now. */
  item: fileItem.optional(),
  lines: z.strictObject({ start: line, end: line, digest }).optional(),
  /** The checkouts that have it. */
  workspaces: z
    .array(z.strictObject({ workspaceId: snapshotWorkspaceId, name }))
    .max(FILE_REFERENCE_LIMITS.workspaces)
    .optional()
})

export const fileReferencePickParams = z.strictObject({
  projectKey: projectScope,
  /** Ask again with the same ID while the answer is `choosing`. */
  operationId: snapshotKey,
  item: fileItem
})
export const fileReferencePickResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('picked'),
    item: fileItem,
    /** The workspace or the item outside the project, never where it is. */
    name,
    place: z.discriminatedUnion('kind', [
      workspacePlace,
      z.strictObject({ kind: z.literal('external'), handle })
    ])
  }),
  z.strictObject({
    status: z.enum(['choosing', 'cancelled', 'busy', 'unavailable', 'unsupported'])
  })
])

export const fileReferenceInspectParams = z.strictObject({
  projectKey: projectScope,
  references: z.array(fileReference).min(1).max(FILE_REFERENCE_LIMITS.references)
})
/** One result for each reference, in the same order. */
export const fileReferenceInspectResult = z.strictObject({
  results: z.array(fileReferenceInspection).max(FILE_REFERENCE_LIMITS.references)
})

export const fileReferenceOpenParams = z.strictObject({
  projectKey: projectScope,
  reference: fileReference
})
export const fileReferenceOpenResult = z.strictObject({
  opened: z.boolean(),
  result: fileReferenceInspection
})

export type FileItem = z.infer<typeof fileItem>
export type FileReference = z.infer<typeof fileReference>
export type FileReferenceInspection = z.infer<typeof fileReferenceInspection>
export type FileReferencePickResult = z.infer<typeof fileReferencePickResult>
export type FileReferenceOpenResult = z.infer<typeof fileReferenceOpenResult>
