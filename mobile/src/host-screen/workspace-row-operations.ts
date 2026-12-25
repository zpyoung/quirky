import { z } from 'zod'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../../src/shared/execution-host'
import { worktreeRemovalReplyTimeoutMs } from '../../../src/shared/worktree/archive-hook-removal-gate'
import type { RpcClient } from '../transport/rpc-client'
import {
  scopeRpcClientToExecutionHost,
  workspaceRouteExecutionHost
} from '../transport/execution-host-scoped-rpc-client'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { salvagedTextList } from '../transport/salvaged-reply-fields'
import { resolveWorktreeHostId } from '../worktree/worktree-host-context-labels'
import type { Worktree } from '../worktree/workspace-list-types'

export function workspaceRowOwner(
  client: RpcClient | null,
  capabilities: readonly string[],
  item: Worktree,
  repoHosts: ReadonlyMap<string, ExecutionHostId>
) {
  const hostId = resolveWorktreeHostId(item, repoHosts)
  const executionHost = workspaceRouteExecutionHost(client, capabilities, hostId)
  return {
    hostId,
    executionHost,
    client:
      client && executionHost !== null
        ? executionHost
          ? scopeRpcClientToExecutionHost(client, executionHost)
          : client
        : null
  }
}

export const folderWorkspaceCreate = rpcResultOrThrow({
  name: 'folderWorkspace.mobile-create',
  method: 'folderWorkspace.create',
  read: rpcResultVariant(
    'mobile-folder-workspace',
    z.object({
      folderWorkspace: z
        .object({
          id: z.string(),
          name: z.string(),
          executionHostId: z.string().nullish(),
          connectionId: z.string().nullish(),
          tags: salvagedTextList('tags')
        })
        .transform((row) => ({ ...row, hostId: getRepoExecutionHostId(row) }))
    })
  )
})

export const folderWorkspaceUpdate = rpcResultOrThrow({
  name: 'folderWorkspace.mobile-row-update',
  method: 'folderWorkspace.update',
  read: rpcResultVariant(
    'mobile-folder-workspace-updated',
    z.object({ folderWorkspace: z.object({ id: z.string() }) })
  )
})

export const folderWorkspaceDelete = rpcResultOrThrow({
  name: 'folderWorkspace.mobile-row-delete',
  method: 'folderWorkspace.delete',
  read: rpcResultVariant('mobile-folder-workspace-deleted', z.object({ deleted: z.literal(true) }))
})

export const worktreeUnreadWrite = rpcResultOrThrow({
  name: 'worktree.mobile-row-unread',
  method: 'worktree.set',
  read: rpcResultVariant(
    'mobile-worktree-updated',
    z.object({ worktree: z.object({ id: z.string() }) })
  )
})

const archiveReview = z.object({
  kind: z.enum(['git', 'folder']),
  script: z.string().nullable(),
  hash: z.string()
})

export const workspaceArchiveReview = rpcResultOrThrow({
  name: 'repo.mobile-archive-review',
  method: 'repo.hooks',
  read: rpcResultVariant(
    'mobile-archive-review',
    z.object({ archiveReview: archiveReview.nullable().optional() })
  )
})

export const folderWorkspaceArchiveGroups = rpcResultOrThrow({
  name: 'projectGroup.mobile-archive-review',
  method: 'projectGroup.list',
  read: rpcResultVariant(
    'mobile-folder-archive-groups',
    z.object({
      groups: z.array(
        z.object({
          id: z.string(),
          folderScripts: z.object({ archive: z.string() }).nullish()
        })
      )
    })
  )
})

export const folderWorkspaceArchiveList = rpcResultOrThrow({
  name: 'folderWorkspace.mobile-archive-review',
  method: 'folderWorkspace.list',
  read: rpcResultVariant(
    'mobile-folder-archive-list',
    z.object({
      folderWorkspaces: z.array(z.object({ id: z.string(), projectGroupId: z.string() }))
    })
  )
})

export const dirtyWorktreeRemovalError = z.object({
  code: z.literal('conflict'),
  message: z.string(),
  data: z
    .object({
      reason: z.literal('worktree_removal_dirty'),
      dirtyStatus: z.string(),
      confirmationToken: z
        .string()
        .refine((token) => token.trim().length > 0)
        .optional()
    })
    .refine(({ dirtyStatus, confirmationToken }) => !confirmationToken || dirtyStatus.trim() !== '')
})
export type DirtyWorktreeRemoval = z.infer<typeof dirtyWorktreeRemovalError>['data']

export type ArchiveDeleteReview = {
  kind: 'git' | 'folder' | 'group-folder'
  script: string | null
  hash: string
}
export function archiveDeleteOptions(review: ArchiveDeleteReview | null | undefined) {
  if (!review || review.kind === 'group-folder') {
    return { options: {}, timeoutMs: worktreeRemovalReplyTimeoutMs(Boolean(review?.script)) }
  }
  return {
    timeoutMs: worktreeRemovalReplyTimeoutMs(Boolean(review.script)),
    options:
      review.kind === 'git'
        ? { runHooks: true, approvedArchiveHash: review.hash }
        : review.hash
          ? { runHooks: true, approvedFolderArchiveHash: review.hash }
          : {}
  }
}
