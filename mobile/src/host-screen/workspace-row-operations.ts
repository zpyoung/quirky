import { z } from 'zod'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../../src/shared/execution-host'
import { worktreeRemovalReplyTimeoutMs } from '../../../src/shared/worktree/archive-hook-removal-gate'
import type { FolderArchiveTarget } from '../../../src/shared/rpc-contract/folder-archive-review'
import type { RpcClient } from '../transport/rpc-client'
import {
  scopeRpcClientToExecutionHost,
  workspaceRouteExecutionHost
} from '../transport/execution-host-scoped-rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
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

export const folderWorkspaceCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.mobile-create',
    method: 'folderWorkspace.create',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-folder-workspace',
      z.object({
        folderWorkspace: z
          .object({
            id: z.string(),
            name: z.string(),
            executionHostId: z.string().nullish(),
            connectionId: z.string().nullish()
          })
          .transform((row) => ({ ...row, hostId: getRepoExecutionHostId(row) }))
      })
    )
  })
)

export const folderWorkspaceUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.mobile-row-update',
    method: 'folderWorkspace.update',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-folder-workspace-updated',
      z.object({ folderWorkspace: z.object({ id: z.string() }) })
    )
  })
)

export const folderWorkspaceDelete = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.mobile-row-delete',
    method: 'folderWorkspace.delete',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-folder-workspace-deleted',
      z.object({ deleted: z.literal(true) })
    )
  })
)

export const reviewedFolderArchiveRemoval = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.mobile-reviewed-remove',
    method: 'folderWorkspace.removeReviewed',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-reviewed-folder-removed',
      z.object({
        removed: z.literal(true),
        folderArchiveExecution: z.unknown().optional(),
        archiveHookRan: z.unknown().optional()
      })
    )
  })
)

export const worktreeUnreadWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.mobile-row-unread',
    method: 'worktree.set',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-worktree-updated',
      z.object({ worktree: z.object({ id: z.string() }) })
    )
  })
)

const archiveReview = z.object({
  kind: z.enum(['git', 'folder']),
  script: z.string().nullable(),
  hash: z.string(),
  cwd: z.string().min(1).optional(),
  returnsRemovalReceipt: z.unknown().optional(),
  folderArchiveReviewVersion: z.unknown().optional(),
  registeredAt: z.number().finite().optional()
})

export const workspaceArchiveReview = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.mobile-archive-review',
    method: 'repo.hooks',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-archive-review',
      z.object({ archiveReview: archiveReview.nullable().optional() })
    )
  })
)

export const folderWorkspaceArchiveGroups = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'projectGroup.mobile-archive-review',
    method: 'projectGroup.list',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-folder-archive-groups',
      z.object({
        supportsFolderScripts: z.unknown().optional(),
        folderArchiveReviewVersion: z.unknown().optional(),
        groups: z.array(
          z.object({
            id: z.string(),
            folderScripts: z.object({ archive: z.string() }).nullish()
          })
        )
      })
    )
  })
)

export const folderWorkspaceArchiveList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.mobile-archive-review',
    method: 'folderWorkspace.list',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'mobile-folder-archive-list',
      z.object({
        folderWorkspaces: z.array(
          z.object({
            id: z.string(),
            projectGroupId: z.string(),
            folderPath: z.string().min(1),
            createdAt: z.number().finite().optional()
          })
        )
      })
    )
  })
)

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
  cwd?: string
  folderProof?: { runtimeId: string; target: FolderArchiveTarget }
}
export function archiveDeleteOptions(review: ArchiveDeleteReview | null | undefined) {
  if (review?.kind !== 'git') {
    return { options: {}, timeoutMs: worktreeRemovalReplyTimeoutMs(Boolean(review?.script)) }
  }
  return {
    timeoutMs: worktreeRemovalReplyTimeoutMs(Boolean(review.script)),
    options: { runHooks: true, approvedArchiveHash: review.hash }
  }
}
