import { toast } from 'sonner'
import { assertWorkspaceAttachmentWriteCapability } from '../../../../runtime/runtime-workspace-attachment-capabilities'
import type { WorkspaceAttachmentMutation } from '../../../../../../shared/workspace-attachment-mutation'
import { getLegacyWorkspaceReviewSelectionUpdates } from '../../../../../../shared/workspace-attachment-legacy'
import { WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY } from '../../../../../../shared/workspace-attachment-capabilities'
import {
  assertRuntimeEnvironmentCapability,
  callRuntimeRpc,
  runtimeEnvironmentSupportsCapability
} from '../../../../runtime/runtime-rpc-client'
import {
  TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY
} from '../../../../../../shared/protocol-version'
import {
  WORKTREE_TAGS_RUNTIME_CAPABILITY,
  WORKTREE_STATUS_REVIEW_OVERRIDE_RUNTIME_CAPABILITY
} from '../../../../../../shared/worktree-runtime-capabilities'
import { toRuntimeWorktreeSelector } from '../../../../runtime/runtime-worktree-selector'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type { WorktreeTagMutation } from '../../../../../../shared/worktree-tags/worktree-tag-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host'
import { encodePushTargetClearForRuntimeRpc } from './hosted-review-link-mutation'

type PendingDisplayNameWrite = {
  worktreeId: string
  executionHostId?: ExecutionHostId
}

const pendingDisplayNameWrites = new Set<PendingDisplayNameWrite>()

function pendingDisplayNameWriteMatches(
  write: PendingDisplayNameWrite,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  return (
    write.worktreeId === worktreeId &&
    (write.executionHostId === undefined ||
      executionHostId === undefined ||
      write.executionHostId === executionHostId)
  )
}

export function isDisplayNamePersistencePending(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  for (const write of pendingDisplayNameWrites) {
    if (pendingDisplayNameWriteMatches(write, worktreeId, executionHostId)) {
      return true
    }
  }
  return false
}

export function persistWorktreeMeta(
  target: RuntimeClientTarget,
  worktreeId: string,
  updates: Partial<WorktreeMeta> & WorkspaceAttachmentMutation & WorktreeTagMutation,
  executionHostId?: ExecutionHostId,
  identityKey?: string
): Promise<void> {
  const operation = persistWorktreeMetaUntracked(
    target,
    worktreeId,
    updates,
    executionHostId,
    identityKey
  )
  if (!('displayName' in updates)) {
    return operation
  }
  const write: PendingDisplayNameWrite = {
    worktreeId,
    executionHostId
  }
  pendingDisplayNameWrites.add(write)
  void operation.then(
    () => pendingDisplayNameWrites.delete(write),
    () => pendingDisplayNameWrites.delete(write)
  )
  return operation
}

function rejectUnsupportedReviewOverride(): never {
  const message = translate(
    'auto.workspaceBoard.updateRemoteToMoveMerged',
    'Update the remote runtime to move merged work out of Done.'
  )
  toast.error(message)
  throw new Error(message)
}

function verifyReviewOverrideSaved(
  updates: Partial<WorktreeMeta>,
  saved: { workspaceStatusReviewOverride?: string | null } | null | undefined,
  target: RuntimeClientTarget
): void {
  if (
    updates.workspaceStatusReviewOverride &&
    saved?.workspaceStatusReviewOverride !== updates.workspaceStatusReviewOverride
  ) {
    if (target.kind === 'local') {
      const message = translate(
        'auto.workspaceBoard.saveMoveFailed',
        'Couldn’t save this workspace’s status. It may have been removed.'
      )
      toast.error(message)
      throw new Error(message)
    }
    rejectUnsupportedReviewOverride()
  }
}

async function persistWorktreeMetaUntracked(
  target: RuntimeClientTarget,
  worktreeId: string,
  updates: Partial<WorktreeMeta> & WorkspaceAttachmentMutation & WorktreeTagMutation,
  executionHostId?: ExecutionHostId,
  identityKey?: string
): Promise<void> {
  if (target.kind === 'local') {
    const saved = await window.api.worktrees.updateMeta({
      worktreeId,
      ...(executionHostId ? { executionHostId } : {}),
      updates: updates
    })
    verifyReviewOverrideSaved(updates, saved, target)
    return
  }
  if (
    target.kind === 'environment' &&
    'workspaceStatusReviewOverride' in updates &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      WORKTREE_STATUS_REVIEW_OVERRIDE_RUNTIME_CAPABILITY
    ))
  ) {
    rejectUnsupportedReviewOverride()
  }
  await assertWorkspaceAttachmentWriteCapability(target, updates)
  // Why: `worktree.set` parses in strip mode, so an older runtime drops the key
  // and applies the rest. Both gates key off presence, not value — a dropped
  // *clear* strands a stale link that the Issue row then hides.
  if (
    target.kind === 'environment' &&
    ('linkedWorkItem' in updates || 'linkedTaskSourceContext' in updates)
  ) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.877e3638d8',
        'Update the remote runtime to change this workspace’s linked issue'
      )
    )
  }
  // task-source-context.v1 is a sound proxy for the Linear keys: #5322 added them
  // to the schema and is an ancestor of the commit introducing that capability.
  if (target.kind === 'environment' && 'linkedLinearIssue' in updates) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.4367540861',
        'Update the remote runtime to link Linear issues'
      )
    )
  }
  // older hosts strip addTags/removeTags and still report success
  if (target.kind === 'environment' && ('addTags' in updates || 'removeTags' in updates)) {
    await assertRuntimeEnvironmentCapability(
      target.environmentId,
      WORKTREE_TAGS_RUNTIME_CAPABILITY,
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.worktreeTags',
        'Update the remote runtime to tag this workspace'
      )
    )
  }
  let compatibleUpdates = updates
  const legacySelection = getLegacyWorkspaceReviewSelectionUpdates(updates)
  if (
    legacySelection !== updates &&
    target.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY
    ))
  ) {
    compatibleUpdates = legacySelection
  }
  if (target.kind === 'environment' && 'suppressedGitHubPR' in updates) {
    if (typeof updates.suppressedGitHubPR === 'number' && updates.suppressedGitHubPR > 0) {
      await assertRuntimeEnvironmentCapability(
        target.environmentId,
        WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
        translate(
          'auto.store.slices.worktrees.metadata.worktree.meta.persist.github.pr.suppression',
          'Update the remote runtime to unlink GitHub pull requests'
        )
      )
    } else if (
      updates.suppressedGitHubPR === null &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY
      ))
    ) {
      const olderHostUpdates = { ...compatibleUpdates }
      delete olderHostUpdates.suppressedGitHubPR
      compatibleUpdates = olderHostUpdates
    }
  }
  const result = await callRuntimeRpc<{
    worktree: {
      firstAgentMessageRenameError?: string | null
      workspaceStatusReviewOverride?: string | null
    }
  }>(
    target,
    'worktree.set',
    {
      worktree: identityKey ? `identity:${identityKey}` : toRuntimeWorktreeSelector(worktreeId),
      ...encodePushTargetClearForRuntimeRpc(compatibleUpdates)
    },
    { timeoutMs: 15_000 }
  )
  verifyReviewOverrideSaved(updates, result.worktree, target)
  if (
    updates.firstAgentMessageRenameError === null &&
    result.worktree.firstAgentMessageRenameError
  ) {
    throw new Error(
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.dismissNameFailure',
        'Update the remote runtime to dismiss workspace naming failures.'
      )
    )
  }
}
