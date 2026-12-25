import { getWorktreeExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import type { WorkspaceRowFactReader } from '../../../../shared/workspace-view/workspace-row-filters'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDefaultBranchWorkspace,
  isDetachedHeadWorkspace
} from '../../../../shared/worktree/workspace-kinds'
import { isWorkspaceOwnedBySomeoneElse } from '../../../../shared/workspace-creator-visibility'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  DIRECT_TAGS_ONLY,
  type WorkspaceTagReader
} from '../../../../shared/worktree-tags/inherited-tags'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { isInactiveWorkspace } from '@/lib/worktree-activity-state'

export type DesktopWorkspaceRowFactInputs = {
  repoMap: ReadonlyMap<string, Repo>
  defaultHostId: ExecutionHostId
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId: Record<string, string[]> | null
  browserTabsByWorktree?: Record<string, { id: string }[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  /** Rows in a PTY-rebind grace window; read as unverifiable, never as asleep (#15996). */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
  /** Archived rows stay out of the list unless Hide › Archived is off. */
  showArchivedWorkspaces?: boolean
  /** Host-qualified keys the list is limited to; the Needs you view's members. Null means no limit. */
  onlyWorktreeKeys?: ReadonlySet<string> | null
  /** Reads own and inherited tags; without it a row matches only its own. */
  workspaceTags?: WorkspaceTagReader
}

/** The desktop's answers to the Workspace options filters, read off its own worktrees and tabs. */
export function buildDesktopWorkspaceRowFactReader(
  inputs: DesktopWorkspaceRowFactInputs
): WorkspaceRowFactReader<Worktree> {
  return {
    isArchived: (worktree) =>
      (worktree.isArchived && inputs.showArchivedWorkspaces !== true) ||
      (inputs.onlyWorktreeKeys != null &&
        !inputs.onlyWorktreeKeys.has(getWorktreeHostIdentity(worktree))),
    tags: (inputs.workspaceTags ?? DIRECT_TAGS_ONLY).tagsOfWorktree,
    isFolderWorkspace: (worktree) => parseWorkspaceKey(worktree.id)?.type === 'folder',
    repoId: (worktree) => worktree.repoId,
    hostId: (worktree) => {
      const repo = inputs.repoMap.get(worktree.repoId)
      return repo ? getWorktreeExecutionHostId(worktree, repo, inputs.defaultHostId) : null
    },
    isOtherClient: (worktree) =>
      isWorkspaceOwnedBySomeoneElse(worktree, inputs.pairedDeviceIdsByEnvironment),
    isDefaultBranch: (worktree) =>
      isDefaultBranchWorkspace(worktree, inputs.repoMap.get(worktree.repoId)),
    isAutomationCreated: isAutomationGeneratedWorkspace,
    isCliCreated: isCliCreatedWorkspace,
    isDetachedHead: isDetachedHeadWorkspace,
    isMainWorktree: (worktree) => worktree.isMainWorktree,
    isSleeping: (worktree) =>
      inputs.sleepingSweepExemptWorktreeIds?.has(worktree.id) !== true &&
      isInactiveWorkspace(
        worktree.id,
        inputs.tabsByWorktree,
        inputs.ptyIdsByTabId,
        inputs.browserTabsByWorktree,
        inputs.worktreeIdsWithLiveAgent,
        inputs.worktreeIdsWithStructuredChat
      )
  }
}
