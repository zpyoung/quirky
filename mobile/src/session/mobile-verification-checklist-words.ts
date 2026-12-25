import type { VerificationItem } from '../../../src/shared/verification-checklist'
import type { Translate } from '../i18n/mobile-i18n'

export function checkStatusWord(status: VerificationItem['status'], t: Translate): string {
  switch (status) {
    case 'passed':
      return t('session.checks.statusPassed', 'Passed')
    case 'failed':
      return t('session.checks.statusFailed', 'Failed')
    case 'pending':
      return t('session.checks.statusPending', 'Running')
    case 'skipped':
      return t('session.checks.statusSkipped', 'Skipped')
    case 'unavailable':
      return t('session.checks.statusUnavailable', 'Unavailable')
    case 'stale':
      return t('session.checks.statusStale', 'Out of date')
    case 'canceled':
      return t('session.checks.statusCanceled', 'Canceled')
    case 'unverified':
      return t('session.checks.statusUnverified', 'Not verified')
  }
}

/** Why an item is open, in desktop's words; null for a reason a newer host gives. */
export function checkReasonWords(reason: string | null, t: Translate): string | null {
  switch (reason) {
    case 'input_changed':
      return t('session.checks.reasonInputChanged', 'Files changed since it ran')
    case 'marked_stale':
      return t('session.checks.reasonMarkedStale', 'Files changed since it ran')
    case 'config_changed':
      return t('session.checks.reasonConfigChanged', 'The repository’s checks changed since it ran')
    case 'requirement_changed':
      return t('session.checks.reasonRequirementChanged', 'The approved scope changed since it ran')
    case 'not_run':
      return t('session.checks.reasonNotRun', 'Hasn’t run on these files')
    case 'runs_in_ci':
      return t('session.checks.reasonRunsInCi', 'Runs in CI, which hasn’t reported on these files')
    case 'partial_run':
      return t('session.checks.reasonPartialRun', 'Ran on only some of the files it needs')
    case 'no_permitted_check':
      return t('session.checks.reasonNoPermittedCheck', 'The repository has no check for this')
    case 'no_check_mapped':
      return t('session.checks.reasonNoCheckMapped', 'No check covers this behavior')
    case 'mapped_check_missing':
      return t('session.checks.reasonMappedCheckMissing', 'Its check isn’t part of this list')
    case 'changed_files_unknown':
      return t('session.checks.reasonChangedFilesUnknown', 'Quirky can’t tell which files it needs')
    case 'check_files_changed':
      return t(
        'session.checks.reasonCheckFilesChanged',
        'This chat changed the files that define it'
      )
    case 'policy_changed':
      return t(
        'session.checks.reasonPolicyChanged',
        'quirky.yaml’s list changed in this chat. The earlier list still applies.'
      )
    case 'policy_unreadable':
      return t(
        'session.checks.reasonPolicyUnreadable',
        'Quirky can’t read all of quirky.yaml’s list'
      )
    case 'lock_busy':
      return t(
        'session.checks.reasonLockBusy',
        'Another check was running, so this one didn’t start'
      )
    case 'host_restarted':
      return t('session.checks.reasonHostRestarted', 'Quirky restarted while it ran')
    case 'files_changed_during_run':
      return t('session.checks.reasonFilesChangedDuringRun', 'Files changed while it ran')
    case 'input_unconfirmed':
      return t(
        'session.checks.reasonInputUnconfirmed',
        'It ended before Quirky could read the files it ran on'
      )
    case 'folder_unknown':
      return t('session.checks.reasonFolderUnknown', 'Quirky can’t tell which folder it ran in')
    case 'ending_unknown':
      return t('session.checks.reasonEndingUnknown', 'Quirky didn’t see how it ended')
    case 'needs_live_failure':
      return t(
        'session.checks.reasonNeedsLiveFailure',
        'Only a live failure could show this, so Quirky won’t run it'
      )
    case 'suggestion_outdated':
      return t('session.checks.reasonSuggestionOutdated', 'Suggested for earlier files or checks')
    case 'ci_check_missing':
      return t('session.checks.reasonCiCheckMissing', 'CI didn’t run it')
    case 'skipped_by_repository':
      return t('session.checks.reasonSkippedByRepository', 'The repository leaves this one out')
    case 'folder_too_large':
      return t('session.checks.reasonFolderTooLarge', 'The folder is too large to compare')
    case 'folder_unreadable':
      return t('session.checks.reasonFolderUnreadable', 'Quirky can’t read the workspace’s files')
    case 'snapshot_failed':
      return t('session.checks.reasonSnapshotFailed', 'Quirky can’t read the workspace’s files')
    default:
      return null
  }
}
