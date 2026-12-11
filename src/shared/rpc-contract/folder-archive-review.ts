import { z } from 'zod'

export const FOLDER_ARCHIVE_REVIEW_VERSION = 1

export const FolderArchiveTarget = z.object({
  folderPath: z.string().min(1),
  registeredAt: z.number().finite(),
  projectGroupId: z.string().min(1).optional()
})
export type FolderArchiveTarget = z.infer<typeof FolderArchiveTarget>

export const GroupFolderArchivePreview = z.object({
  script: z.string().nullable(),
  hash: z.string(),
  folderArchiveReviewVersion: z.literal(FOLDER_ARCHIVE_REVIEW_VERSION),
  target: FolderArchiveTarget.extend({ projectGroupId: z.string().min(1) })
})
export type GroupFolderArchivePreview = z.infer<typeof GroupFolderArchivePreview>

export const ReviewedFolderArchiveRemoval = z.object({
  runtimeId: z.string().min(1),
  approvedHash: z.string().regex(/^[a-f0-9]{64}$/),
  target: FolderArchiveTarget,
  workspace: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('group-folder'), id: z.string().min(1) }),
    z.object({
      kind: z.literal('folder'),
      id: z.string().min(1),
      allowFailedArchiveHook: z.boolean().optional()
    })
  ])
})
export type ReviewedFolderArchiveRemoval = z.infer<typeof ReviewedFolderArchiveRemoval>

export const FOLDER_ARCHIVE_REVIEW_CHANGED =
  'The folder or its host changed. Review the archive script again before removing the workspace.'
export const FOLDER_ARCHIVE_UNSUPPORTED =
  'Archive script did not run. This host does not support reviewed folder archives.'
export const FOLDER_ARCHIVE_UNCONFIRMED =
  'The host did not confirm that the folder archive script ran. Check the shared folder before retrying.'
export const FOLDER_ARCHIVE_NOT_EXECUTED = 'The folder archive script did not run.'
