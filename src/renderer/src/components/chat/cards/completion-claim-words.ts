import type {
  CompletionClaim,
  CompletionTrace,
  CompletionWarningKind
} from '../../../../../shared/verification-checklist'
import { translate } from '@/i18n/i18n'
import { checkStatusWord } from './verification-checklist-words'

/** What the finished turn lacks for one item. */
export function warningWords(kind: CompletionWarningKind): string {
  switch (kind) {
    case 'contradicted':
      return translate(
        'components.chat.checks.warnContradicted',
        'Contradicted: the last result on these files is a failure'
      )
    case 'stale':
      return translate(
        'components.chat.checks.warnStale',
        'Stale: the result it had no longer applies'
      )
    case 'missing':
      return translate(
        'components.chat.checks.warnMissing',
        'Missing: there is no result for these files'
      )
    case 'pending':
      return translate('components.chat.checks.warnPending', 'Pending: it hasn’t ended yet')
    case 'unsupported':
      return translate(
        'components.chat.checks.warnUnsupported',
        'Unsupported: nothing verified here confirms the work'
      )
  }
}

export function reportedWords(said: CompletionClaim['reported'][number]['said']): string {
  return translate('components.chat.checks.claimSaid', 'Agent reported: {{result}}', {
    result:
      said === 'not-run'
        ? translate('components.chat.checks.claimNotRun', 'Not run')
        : checkStatusWord(said)
  })
}

/** What Observe adds, and what stays unknown without it. */
export function traceWords(state: CompletionTrace['state']): string {
  switch (state) {
    case 'recorded':
      return translate(
        'components.chat.checks.claimTraceRecorded',
        'Observe recorded this turn. That verifies nothing by itself.'
      )
    case 'incomplete':
      return translate(
        'components.chat.checks.claimTraceIncomplete',
        'Observe hasn’t recorded all of this turn.'
      )
    case 'off':
      return translate(
        'components.chat.checks.claimTraceOff',
        'Observe is off, so Quirky only knows what the chat recorded.'
      )
    case 'unavailable':
      return translate(
        'components.chat.checks.claimTraceUnavailable',
        'Observe’s record of this turn can’t be read.'
      )
  }
}

export function evidenceWords(ids: readonly string[]): string {
  return translate('components.chat.checks.claimEvidence', 'Evidence: {{ids}}', {
    ids: ids.join(', ')
  })
}
