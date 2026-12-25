import type {
  CompletionClaim,
  CompletionTrace,
  CompletionWarningKind
} from '../../../src/shared/verification-checklist'
import type { Translate } from '../i18n/mobile-i18n'
import { checkStatusWord } from './mobile-verification-checklist-words'

/** What the finished turn lacks for one item. */
export function warningWords(kind: CompletionWarningKind, t: Translate): string {
  switch (kind) {
    case 'contradicted':
      return t(
        'session.checks.warnContradicted',
        'Contradicted: the last result on these files is a failure'
      )
    case 'stale':
      return t('session.checks.warnStale', 'Stale: the result it had no longer applies')
    case 'missing':
      return t('session.checks.warnMissing', 'Missing: there is no result for these files')
    case 'pending':
      return t('session.checks.warnPending', 'Pending: it hasn’t ended yet')
    case 'unsupported':
      return t(
        'session.checks.warnUnsupported',
        'Unsupported: nothing verified here confirms the work'
      )
  }
}

export function reportedWords(
  said: CompletionClaim['reported'][number]['said'],
  t: Translate
): string {
  return t('session.checks.claimSaid', 'Agent reported: {{result}}', {
    result:
      said === 'not-run' ? t('session.checks.claimNotRun', 'Not run') : checkStatusWord(said, t)
  })
}

/** What Observe adds, and what stays unknown without it. */
export function traceWords(state: CompletionTrace['state'], t: Translate): string {
  switch (state) {
    case 'recorded':
      return t(
        'session.checks.claimTraceRecorded',
        'Observe recorded this turn. That verifies nothing by itself.'
      )
    case 'incomplete':
      return t('session.checks.claimTraceIncomplete', 'Observe hasn’t recorded all of this turn.')
    case 'off':
      return t(
        'session.checks.claimTraceOff',
        'Observe is off, so Quirky only knows what the chat recorded.'
      )
    case 'unavailable':
      return t(
        'session.checks.claimTraceUnavailable',
        'Observe’s record of this turn can’t be read.'
      )
  }
}

export function evidenceWords(ids: readonly string[], t: Translate): string {
  return t('session.checks.claimEvidence', 'Evidence: {{ids}}', { ids: ids.join(', ') })
}
