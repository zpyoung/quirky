import type { WorktreeBranchDeleteOutcome } from '../../shared/worktree/create-types'
import {
  formatArchiveHookOverride,
  type ArchiveHookOverride
} from '../../shared/worktree/archive-hook-removal-gate'

type HookWarningResult = {
  warning?: string
  archiveHookOverride?: ArchiveHookOverride
}

type PreservedBranchResult = {
  branchDeleteOutcome?: WorktreeBranchDeleteOutcome
  preservedBranch?: {
    branchName: string
    reason?: 'detached-commits'
  }
}

export function printHookWarning(result: HookWarningResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.warning) {
    console.error(`warning: ${result.warning}`)
  }
  // Why (#19334): a waived archive-hook failure is the one case where Quirky deleted a checkout
  // whose archive step did not succeed. It has to stay visible in human output.
  if (result.archiveHookOverride) {
    console.error(`warning: ${formatArchiveHookOverride(result.archiveHookOverride)}`)
  }
}

export function printPreservedBranchWarning(result: PreservedBranchResult, json: boolean): void {
  if (json) {
    return
  }
  if (result.preservedBranch) {
    const { branchName, reason } = result.preservedBranch
    console.error(
      reason === 'detached-commits'
        ? `warning: saved the workspace's unpushed commits on new local branch "${branchName}"`
        : `warning: local branch "${branchName}" was kept because Git could not safely delete it`
    )
    return
  }
  if (result.branchDeleteOutcome === 'checked-out') {
    console.error('warning: local branch was kept because it is checked out in another worktree')
  }
}
