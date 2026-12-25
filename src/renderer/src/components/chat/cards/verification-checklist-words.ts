import { translate } from '@/i18n/i18n'
import type { VerificationItem } from '../../../../../shared/verification-checklist'

export function checkStatusWord(status: VerificationItem['status']): string {
  switch (status) {
    case 'passed':
      return translate('components.chat.checks.statusPassed', 'Passed')
    case 'failed':
      return translate('components.chat.checks.statusFailed', 'Failed')
    case 'pending':
      return translate('components.chat.checks.statusPending', 'Running')
    case 'skipped':
      return translate('components.chat.checks.statusSkipped', 'Skipped')
    case 'unavailable':
      return translate('components.chat.checks.statusUnavailable', 'Unavailable')
    case 'stale':
      return translate('components.chat.checks.statusStale', 'Out of date')
    case 'canceled':
      return translate('components.chat.checks.statusCanceled', 'Canceled')
    case 'unverified':
      return translate('components.chat.checks.statusUnverified', 'Not verified')
  }
}

/** Why an item is open; null for a reason a newer host gives. */
export function checkReasonWords(reason: string | null): string | null {
  switch (reason) {
    case 'input_changed':
      return translate('components.chat.checks.reasonInputChanged', 'Files changed since it ran')
    case 'marked_stale':
      return translate('components.chat.checks.reasonMarkedStale', 'Files changed since it ran')
    case 'config_changed':
      return translate(
        'components.chat.checks.reasonConfigChanged',
        'The repository’s checks changed since it ran'
      )
    case 'requirement_changed':
      return translate(
        'components.chat.checks.reasonRequirementChanged',
        'The approved scope changed since it ran'
      )
    case 'not_run':
      return translate('components.chat.checks.reasonNotRun', 'Hasn’t run on these files')
    case 'runs_in_ci':
      return translate(
        'components.chat.checks.reasonRunsInCi',
        'Runs in CI, which hasn’t reported on these files'
      )
    case 'partial_run':
      return translate(
        'components.chat.checks.reasonPartialRun',
        'Ran on only some of the files it needs'
      )
    case 'no_permitted_check':
      return translate(
        'components.chat.checks.reasonNoPermittedCheck',
        'The repository has no check for this'
      )
    case 'no_check_mapped':
      return translate(
        'components.chat.checks.reasonNoCheckMapped',
        'No check covers this behavior'
      )
    case 'mapped_check_missing':
      return translate(
        'components.chat.checks.reasonMappedCheckMissing',
        'Its check isn’t part of this list'
      )
    case 'changed_files_unknown':
      return translate(
        'components.chat.checks.reasonChangedFilesUnknown',
        'Quirky can’t tell which files it needs'
      )
    case 'check_files_changed':
      return translate(
        'components.chat.checks.reasonCheckFilesChanged',
        'This chat changed the files that define it'
      )
    case 'policy_changed':
      return translate(
        'components.chat.checks.reasonPolicyChanged',
        'quirky.yaml’s list changed in this chat. The earlier list still applies.'
      )
    case 'policy_unreadable':
      return translate(
        'components.chat.checks.reasonPolicyUnreadable',
        'Quirky can’t read all of quirky.yaml’s list'
      )
    case 'lock_busy':
      return translate(
        'components.chat.checks.reasonLockBusy',
        'Another check was running, so this one didn’t start'
      )
    case 'host_restarted':
      return translate(
        'components.chat.checks.reasonHostRestarted',
        'Quirky restarted while it ran'
      )
    case 'files_changed_during_run':
      return translate(
        'components.chat.checks.reasonFilesChangedDuringRun',
        'Files changed while it ran'
      )
    case 'input_unconfirmed':
      return translate(
        'components.chat.checks.reasonInputUnconfirmed',
        'It ended before Quirky could read the files it ran on'
      )
    case 'folder_unknown':
      return translate(
        'components.chat.checks.reasonFolderUnknown',
        'Quirky can’t tell which folder it ran in'
      )
    case 'ending_unknown':
      return translate(
        'components.chat.checks.reasonEndingUnknown',
        'Quirky didn’t see how it ended'
      )
    case 'needs_live_failure':
      return translate(
        'components.chat.checks.reasonNeedsLiveFailure',
        'Only a live failure could show this, so Quirky won’t run it'
      )
    case 'suggestion_outdated':
      return translate(
        'components.chat.checks.reasonSuggestionOutdated',
        'Suggested for earlier files or checks'
      )
    case 'ci_check_missing':
      return translate('components.chat.checks.reasonCiCheckMissing', 'CI didn’t run it')
    case 'skipped_by_repository':
      return translate(
        'components.chat.checks.reasonSkippedByRepository',
        'The repository leaves this one out'
      )
    case 'folder_too_large':
      return translate(
        'components.chat.checks.reasonFolderTooLarge',
        'The folder is too large to compare'
      )
    case 'folder_unreadable':
      return translate(
        'components.chat.checks.reasonFolderUnreadable',
        'Quirky can’t read the workspace’s files'
      )
    case 'snapshot_failed':
      return translate(
        'components.chat.checks.reasonSnapshotFailed',
        'Quirky can’t read the workspace’s files'
      )
    default:
      return null
  }
}
