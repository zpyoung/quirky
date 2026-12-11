import { translate } from '@/i18n/i18n'
import {
  getWorkspaceCleanupCommitProtection,
  type WorkspaceCleanupCandidate
} from '../../../../shared/workspace-cleanup'
import type { WorkspaceCleanupGroup } from '../../../../shared/workspace-cleanup-groups'
import {
  formatWorkspaceCleanupIgnoredFilesLabel,
  getUncommittedChangesLabel
} from './workspace-cleanup-candidate-labels'
import { getWorkspaceCleanupCandidateHostLabel } from './workspace-cleanup-host-label'

export type WorkspaceCleanupRowNotice = {
  /** Warning for local files at risk; plain for why a row cannot be deleted. */
  tone: 'warning' | 'plain'
  text: string
}

function getCannotDeleteText(candidate: WorkspaceCleanupCandidate): string {
  if (candidate.blockers.includes('folder-repo')) {
    return translate(
      'components.workspace.cleanup.row.notGit',
      'Not a git workspace. Remove the project from Quirky instead.'
    )
  }
  if (candidate.blockers.includes('ssh-disconnected')) {
    return translate(
      'components.workspace.cleanup.row.unreachable',
      "Can't reach {{host}}. Reconnect to delete, or remove it from Quirky.",
      { host: getWorkspaceCleanupCandidateHostLabel(candidate) }
    )
  }
  if (candidate.blockers.includes('workstream-member')) {
    return translate(
      'components.workspace.cleanup.row.workstreamMember',
      "Can't delete while this workspace is in an open workstream."
    )
  }
  if (candidate.blockers.includes('avatar-held')) {
    return translate(
      'components.workspace.cleanup.row.avatarHeld',
      "Can't delete while held by the avatar."
    )
  }
  if (candidate.blockers.includes('main-worktree')) {
    return translate(
      'components.workspace.cleanup.row.mainCheckout',
      "Can't delete the project's main checkout."
    )
  }
  return getWorkspaceCleanupCommitProtection(candidate) === 'unpushed'
    ? translate(
        'components.workspace.cleanup.row.protectedUnpushedCommits',
        "Has unpushed commits. Bulk cleanup won't delete this workspace."
      )
    : translate(
        'components.workspace.cleanup.row.unverifiedCommitProtection',
        "Couldn't verify this checkout and its commits with the owning host. Refresh or update that host to review it."
      )
}

function getLocalFileParts(candidate: WorkspaceCleanupCandidate): string[] {
  const parts: string[] = []
  const blockers = candidate.blockers
  const { git } = candidate
  const gitUnreadable =
    blockers.includes('git-status-error') ||
    blockers.includes('unknown-base') ||
    git.checkedAt === null
  if (blockers.includes('dirty-files') || git.clean === false) {
    parts.push(
      git.dirtyFileCount
        ? translate(
            'components.workspace.cleanup.row.uncommittedFiles',
            '{{count}} uncommitted files',
            {
              count: git.dirtyFileCount,
              defaultValue_one: '{{count}} uncommitted file'
            }
          )
        : getUncommittedChangesLabel()
    )
  }
  if (blockers.includes('ignored-files')) {
    parts.push(formatWorkspaceCleanupIgnoredFilesLabel(git.atRiskLocalFiles))
  }
  if (gitUnreadable) {
    parts.push(
      translate('components.workspace.cleanup.row.couldntCheck', "Couldn't check for changes")
    )
  }
  return parts
}

/** The row's one optional second line; null when nothing needs saying. */
export function getWorkspaceCleanupRowNotice(
  candidate: WorkspaceCleanupCandidate,
  group: WorkspaceCleanupGroup
): WorkspaceCleanupRowNotice | null {
  if (group === 'cannot-delete') {
    return { tone: 'plain', text: getCannotDeleteText(candidate) }
  }
  const parts = getLocalFileParts(candidate)
  return parts.length > 0 ? { tone: 'warning', text: parts.join(' · ') } : null
}
