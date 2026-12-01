import { translate } from '@/i18n/i18n'
import type { ComposerHarnessRow } from './composer-types'

/** The small line under a harness: where it stands, else what a switch to it starts on. */
export function harnessRowSummary(row: ComposerHarnessRow): string | null {
  if (row.isCurrent) {
    return translate('components.chat.composer.harnessCurrent', 'current')
  }
  if (row.unavailableReason !== null) {
    return row.unavailableReason
  }
  return row.usedHere
    ? translate('components.chat.composer.harnessLastUsedHere', 'last used in this chat')
    : row.startsOn
}
