import { translate } from '@/i18n/i18n'
import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate
} from '../../../../shared/workspace-cleanup'
import { getWorkspaceCleanupGitLabel } from './workspace-cleanup-presentation'
import {
  formatUnpushedCommitCount,
  formatWorkspaceCleanupContextDetail,
  formatWorkspaceCleanupGitStatusLabel,
  getGitStatusUnknownLabel,
  getNoUnpushedCommitsLabel,
  getUncommittedChangesLabel,
  getUnpushedCommitsLabel,
  getWorkspaceCleanupBlockerLabel,
  formatWorkspaceCleanupIgnoredFilesLabel
} from './workspace-cleanup-candidate-labels'

export type StatusPillTone = 'neutral' | 'ready' | 'review' | 'destructive'

export function getWorkspaceCleanupBlockerLabels(candidate: WorkspaceCleanupCandidate): string[] {
  return candidate.blockers.map((blocker) => getBlockerDisplayLabel(candidate, blocker))
}

function getBlockerDisplayLabel(
  candidate: WorkspaceCleanupCandidate,
  blocker: WorkspaceCleanupBlocker
): string {
  return blocker === 'ignored-files'
    ? formatWorkspaceCleanupIgnoredFilesLabel(candidate.git.atRiskLocalFiles)
    : getWorkspaceCleanupBlockerLabel(blocker)
}

type CandidateFactStatus = {
  label: string
  tone: StatusPillTone
  /** Git safety verdict; the row renders these as pills and everything else as muted flags. */
  git: boolean
}

export function getCandidateFactStatuses(
  candidate: WorkspaceCleanupCandidate
): CandidateFactStatus[] {
  const landed = getLandedFactStatus(candidate)
  if (candidate.blockers.length > 0) {
    return [
      ...candidate.blockers.map((blocker) => getBlockerFactStatus(candidate, blocker)),
      ...(landed ? [landed] : [])
    ]
  }
  if (landed) {
    return [landed]
  }
  if (candidate.git.upstreamAhead && candidate.git.upstreamAhead > 0) {
    return [
      {
        label: translate(
          'auto.components.workspace.cleanup.WorkspaceCleanupDialog.9623a5107d',
          'Unpushed commits'
        ),
        tone: 'review',
        git: true
      }
    ]
  }
  if (candidate.git.clean === false) {
    return [
      {
        label: translate(
          'auto.components.workspace.cleanup.WorkspaceCleanupDialog.e97e4580c7',
          'Dirty'
        ),
        tone: 'review',
        git: true
      }
    ]
  }
  if (candidate.reasons.includes('archived')) {
    return [
      {
        label: translate(
          'auto.components.workspace.cleanup.WorkspaceCleanupDialog.archivedStatus',
          'Archived'
        ),
        tone: 'neutral',
        git: false
      }
    ]
  }
  return []
}

function getLandedFactStatus(candidate: WorkspaceCleanupCandidate): CandidateFactStatus | null {
  if (candidate.reasons.includes('merged')) {
    return {
      label: translate(
        'auto.components.workspace.cleanup.WorkspaceCleanupDialog.mergedStatus',
        'Merged'
      ),
      tone: 'ready',
      git: true
    }
  }
  if (candidate.reasons.includes('unchanged')) {
    return {
      label: translate(
        'auto.components.workspace.cleanup.WorkspaceCleanupDialog.unchangedStatus',
        'No new commits'
      ),
      tone: 'ready',
      git: true
    }
  }
  return null
}

const GIT_SAFETY_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'dirty-files',
  'ignored-files',
  'unpushed-commits',
  'unknown-base',
  'git-status-error'
])

function getBlockerFactStatus(
  candidate: WorkspaceCleanupCandidate,
  blocker: WorkspaceCleanupBlocker
): CandidateFactStatus {
  return {
    label:
      blocker === 'dismissed'
        ? translate(
            'auto.components.workspace.cleanup.WorkspaceCleanupDialog.e8b3741ff7',
            'Ignored'
          )
        : getBlockerDisplayLabel(candidate, blocker),
    tone:
      blocker === 'git-status-error' || blocker === 'unknown-base'
        ? 'destructive'
        : blocker === 'dirty-files' || blocker === 'ignored-files' || blocker === 'unpushed-commits'
          ? 'review'
          : 'neutral',
    git: GIT_SAFETY_BLOCKERS.has(blocker)
  }
}

export function formatGitStatus(candidate: WorkspaceCleanupCandidate): string {
  return formatWorkspaceCleanupGitStatusLabel(getWorkspaceCleanupGitLabel(candidate))
}

export function formatBranchSafetyDetails(candidate: WorkspaceCleanupCandidate): string[] {
  const details: string[] = []
  // Commits ahead of the upstream are not at risk once they landed in the base.
  if (candidate.git.upstreamAhead !== null && !isWorkspaceCleanupHeadLanded(candidate.git.merge)) {
    details.push(
      candidate.git.upstreamAhead === 0
        ? getNoUnpushedCommitsLabel()
        : formatUnpushedCommitCount(candidate.git.upstreamAhead)
    )
  }
  return details
}

export function formatContextDetailLabels(candidate: WorkspaceCleanupCandidate): string[] {
  const parts: string[] = []
  if (candidate.localContext.terminalTabCount > 0) {
    parts.push(
      formatWorkspaceCleanupContextDetail('terminal', candidate.localContext.terminalTabCount)
    )
  }
  if (candidate.localContext.cleanEditorTabCount > 0) {
    parts.push(
      formatWorkspaceCleanupContextDetail('editor', candidate.localContext.cleanEditorTabCount)
    )
  }
  if (candidate.localContext.browserTabCount > 0) {
    parts.push(
      formatWorkspaceCleanupContextDetail('browser', candidate.localContext.browserTabCount)
    )
  }
  if (candidate.localContext.diffCommentCount > 0) {
    parts.push(formatWorkspaceCleanupContextDetail('diff', candidate.localContext.diffCommentCount))
  }
  if (candidate.localContext.retainedDoneAgentCount > 0) {
    parts.push(
      formatWorkspaceCleanupContextDetail('agent', candidate.localContext.retainedDoneAgentCount)
    )
  }
  return parts
}

export function formatContextDetails(candidate: WorkspaceCleanupCandidate): string | null {
  const parts = formatContextDetailLabels(candidate)
  return parts.length > 0 ? parts.join(', ') : null
}

export function getDirtyGitLabel(candidate: WorkspaceCleanupCandidate): string | null {
  if (candidate.blockers.includes('git-status-error')) {
    return translate(
      'components.workspace.cleanup.browse.gitStatusCheckFailed',
      'Git status check failed'
    )
  }
  if (candidate.blockers.includes('unknown-base')) {
    return translate(
      'components.workspace.cleanup.browse.gitStatusUnverified',
      'Git status could not be verified'
    )
  }
  if (candidate.blockers.includes('unpushed-commits')) {
    if (candidate.git.upstreamAhead && candidate.git.upstreamAhead > 0) {
      return formatUnpushedCommitCount(candidate.git.upstreamAhead)
    }
    return getUnpushedCommitsLabel()
  }
  if (candidate.git.upstreamAhead && candidate.git.upstreamAhead > 0) {
    return formatUnpushedCommitCount(candidate.git.upstreamAhead)
  }
  if (candidate.git.clean === false) {
    return getUncommittedChangesLabel()
  }
  if (candidate.git.clean == null) {
    return getGitStatusUnknownLabel()
  }
  return null
}

export function shouldShowGitMetadataChip(candidate: WorkspaceCleanupCandidate): boolean {
  return !getCandidateFactStatuses(candidate).some((status) => status.git)
}

export function getContextCount(candidate: WorkspaceCleanupCandidate): number {
  return (
    candidate.localContext.terminalTabCount +
    candidate.localContext.cleanEditorTabCount +
    candidate.localContext.browserTabCount +
    candidate.localContext.diffCommentCount +
    candidate.localContext.retainedDoneAgentCount
  )
}
