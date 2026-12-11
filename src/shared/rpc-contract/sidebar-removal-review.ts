import { z } from 'zod'
import { FolderArchiveTarget } from './folder-archive-review'

export const SIDEBAR_REMOVAL_HELD = 'This workspace is on hold and can’t be deleted.'
export const SIDEBAR_REMOVAL_UNAVAILABLE =
  'Couldn’t verify workspace deletion with its owning host.'
export const SIDEBAR_REMOVAL_CHANGED =
  'The workspace or its owner changed. Review it again before deleting.'

export const SidebarRemovalReceipt = z.string().regex(/^[a-f0-9]{64}$/)

export const SidebarRemovalReviewParams = z.object({ workspaceId: z.string().min(1) })

export const SidebarRemovalCommitParams = SidebarRemovalReviewParams.extend({
  receipt: SidebarRemovalReceipt,
  force: z.boolean().optional(),
  runHooks: z.boolean().optional(),
  allowUnverifiedPtyStop: z.boolean().optional(),
  allowFailedArchiveHook: z.boolean().optional(),
  approvedArchiveHash: z
    .string()
    .regex(/^(?:[a-f0-9]{64})?$/)
    .optional(),
  approvedFolderArchiveHash: SidebarRemovalReceipt.optional(),
  folderArchiveTarget: FolderArchiveTarget.optional()
})

export type SidebarRemovalReview =
  | { status: 'clear'; receipt: string }
  | { status: 'held' | 'unavailable' }
