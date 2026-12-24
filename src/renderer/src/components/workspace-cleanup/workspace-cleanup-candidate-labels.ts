import { translate } from '@/i18n/i18n'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupCandidate
} from '../../../../shared/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree-at-risk-local-files'

type ContextDetailKind = 'terminal' | 'editor' | 'browser' | 'diff' | 'agent'

export function getWorkspaceCleanupBlockerLabel(blocker: WorkspaceCleanupBlocker): string {
  switch (blocker) {
    case 'main-worktree':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.mainWorkspaceBlocker',
        'Main workspace'
      )
    case 'folder-repo':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.folderProjectBlocker',
        'Folder project'
      )
    case 'pinned':
      return translate('auto.components.workspace.cleanup.candidateRow.pinnedBlocker', 'Pinned')
    case 'active-workspace':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.activeWorkspaceBlocker',
        'Active workspace'
      )
    case 'running-terminal':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.runningTerminalBlocker',
        'Running terminal process'
      )
    case 'terminal-liveness-unknown':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.terminalLivenessUnknownBlocker',
        'Terminal liveness unknown'
      )
    case 'dirty-editor-buffer':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.dirtyEditorBufferBlocker',
        'Unsaved editor buffer'
      )
    case 'volatile-local-context':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.volatileLocalContextBlocker',
        'Volatile local context'
      )
    case 'recent-visible-context':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.recentVisibleContextBlocker',
        'Recently visited tabs'
      )
    case 'live-agent':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.liveAgentBlocker',
        'Active agent'
      )
    case 'workstream-member':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.workstreamMemberBlocker',
        'In an open workstream'
      )
    case 'avatar-held':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.avatarHeldBlocker',
        'Held by the avatar'
      )
    case 'open-pr':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.openPrBlocker',
        'Open pull request'
      )
    case 'pr-state-unknown':
      return translate(
        'components.workspace.cleanup.prStateUnknown',
        "Pull request state couldn't be checked"
      )
    case 'ignored-files':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.ignoredFilesBlocker',
        'Ignored local files'
      )
    case 'ssh-disconnected':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.sshDisconnectedBlocker',
        'Remote unavailable'
      )
    case 'git-status-error':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.gitStatusErrorBlocker',
        'Git status unavailable'
      )
    case 'dirty-files':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.dirtyFilesBlocker',
        'Changed files'
      )
    case 'unpushed-commits':
      return getUnpushedCommitsLabel()
    case 'unknown-base':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.unknownBaseBlocker',
        'Could not verify unpushed commits'
      )
    case 'dismissed':
      return translate('auto.components.workspace.cleanup.candidateRow.dismissedBlocker', 'Ignored')
  }
}

/** Names the at-risk ignored files (`.env` first) so the user can weigh them before deleting. */
export function formatWorkspaceCleanupIgnoredFilesLabel(
  files: WorktreeAtRiskLocalFiles | null | undefined
): string {
  if (files && files.samplePaths.length > 0) {
    const extra = files.count - files.samplePaths.length
    const names = files.samplePaths.join(', ') + (extra > 0 ? ` +${extra}` : '')
    return translate(
      'auto.components.workspace.cleanup.candidateRow.ignoredFilesNamed',
      'Ignored files: {{value0}}',
      { value0: names }
    )
  }
  if (files && !files.complete) {
    return translate(
      'auto.components.workspace.cleanup.candidateRow.ignoredFilesUnchecked',
      'Ignored files not fully checked'
    )
  }
  return getWorkspaceCleanupBlockerLabel('ignored-files')
}

export function formatWorkspaceCleanupGitStatusLabel(label: string): string {
  switch (label) {
    case 'Clean':
      return translate('auto.components.workspace.cleanup.candidateRow.cleanGit', 'Clean git')
    case 'Dirty':
      return translate('auto.components.workspace.cleanup.candidateRow.dirtyGit', 'Dirty git')
    case 'Unpushed':
      return getUnpushedCommitsLabel()
    case 'Unknown':
      return translate('auto.components.workspace.cleanup.candidateRow.gitUnknown', 'Git unknown')
  }
  return translate('auto.components.workspace.cleanup.candidateRow.gitUnknown', 'Git unknown')
}

export function getNoUnpushedCommitsLabel(): string {
  return translate(
    'auto.components.workspace.cleanup.candidateRow.noUnpushedCommits',
    'No unpushed commits'
  )
}

export function getUnpushedCommitsLabel(): string {
  return translate(
    'auto.components.workspace.cleanup.candidateRow.unpushedCommits',
    'Unpushed commits'
  )
}

export function formatUnpushedCommitCount(count: number): string {
  return translate(
    'auto.components.workspace.cleanup.candidateRow.unpushedCommitsCount',
    'Unpushed commits: {{value0}}',
    { value0: count }
  )
}

export function getUncommittedChangesLabel(): string {
  return translate(
    'auto.components.workspace.cleanup.candidateRow.uncommittedChanges',
    'Uncommitted changes'
  )
}

export function getGitStatusUnknownLabel(): string {
  return translate(
    'auto.components.workspace.cleanup.candidateRow.gitStatusUnknown',
    'Git status unknown'
  )
}

export function formatWorkspaceCleanupContextDetail(
  kind: ContextDetailKind,
  count: number
): string {
  switch (kind) {
    case 'terminal':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.terminalTabsCount',
        'Terminal tabs: {{value0}}',
        { value0: count }
      )
    case 'editor':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.editorTabsCount',
        'Editor tabs: {{value0}}',
        { value0: count }
      )
    case 'browser':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.browserTabsCount',
        'Browser tabs: {{value0}}',
        { value0: count }
      )
    case 'diff':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.diffNotesCount',
        'Diff notes: {{value0}}',
        { value0: count }
      )
    case 'agent':
      return translate(
        'auto.components.workspace.cleanup.candidateRow.completedAgentsCount',
        'Completed agents: {{value0}}',
        { value0: count }
      )
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Why a workspace is on the list, as one sentence: unpushed or uncommitted work first, since that
 * is what the user must weigh, then how long it has sat archived or idle. Null when no reason
 * applies.
 */
export function getWorkspaceCleanupReasonSentence(
  candidate: Pick<WorkspaceCleanupCandidate, 'reasons' | 'blockers' | 'git' | 'lastActivityAt'>,
  now: number = Date.now()
): string | null {
  const unpushed = candidate.git.upstreamAhead ?? 0
  if (unpushed > 0) {
    return unpushed === 1
      ? translate(
          'auto.components.workspace.cleanup.reasonSentence.unpushed_one',
          'Has {{count}} unpushed commit',
          { count: unpushed }
        )
      : translate(
          'auto.components.workspace.cleanup.reasonSentence.unpushed_other',
          'Has {{count}} unpushed commits',
          { count: unpushed }
        )
  }
  if (candidate.git.clean === false) {
    return translate(
      'auto.components.workspace.cleanup.reasonSentence.uncommitted',
      'Has uncommitted changes'
    )
  }
  if (candidate.reasons.includes('merged')) {
    return translate(
      'auto.components.workspace.cleanup.reasonSentence.merged',
      'Merged into the base branch'
    )
  }
  if (candidate.reasons.includes('orchestration-worker')) {
    return translate(
      'auto.components.workspace.cleanup.reasonSentence.orchestrationWorker',
      'Worker released, its work has landed'
    )
  }
  if (candidate.reasons.includes('automation-run')) {
    return translate(
      'auto.components.workspace.cleanup.reasonSentence.automationRun',
      'Automation run finished'
    )
  }
  if (candidate.reasons.includes('unchanged')) {
    return translate(
      'auto.components.workspace.cleanup.reasonSentence.unchanged',
      'No changes beyond the base branch'
    )
  }
  const days = Math.max(0, Math.floor((now - candidate.lastActivityAt) / DAY_MS))
  if (candidate.reasons.includes('archived')) {
    if (candidate.git.upstreamAhead === 0) {
      return days === 1
        ? translate(
            'auto.components.workspace.cleanup.reasonSentence.archivedNothingUnpushed_one',
            'Archived {{count}} day ago, nothing unpushed',
            { count: days }
          )
        : translate(
            'auto.components.workspace.cleanup.reasonSentence.archivedNothingUnpushed_other',
            'Archived {{count}} days ago, nothing unpushed',
            { count: days }
          )
    }
    return days === 1
      ? translate(
          'auto.components.workspace.cleanup.reasonSentence.archived_one',
          'Archived {{count}} day ago',
          { count: days }
        )
      : translate(
          'auto.components.workspace.cleanup.reasonSentence.archived_other',
          'Archived {{count}} days ago',
          { count: days }
        )
  }
  if (candidate.reasons.includes('idle-clean')) {
    if (candidate.git.clean === true) {
      return days === 1
        ? translate(
            'auto.components.workspace.cleanup.reasonSentence.idleClean_one',
            'Idle {{count}} day, clean',
            { count: days }
          )
        : translate(
            'auto.components.workspace.cleanup.reasonSentence.idleClean_other',
            'Idle {{count}} days, clean',
            { count: days }
          )
    }
    return days === 1
      ? translate(
          'auto.components.workspace.cleanup.reasonSentence.idle_one',
          'Idle {{count}} day',
          { count: days }
        )
      : translate(
          'auto.components.workspace.cleanup.reasonSentence.idle_other',
          'Idle {{count}} days',
          { count: days }
        )
  }
  return null
}
