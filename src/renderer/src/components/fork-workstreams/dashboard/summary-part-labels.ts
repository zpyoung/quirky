import { translate } from '@/i18n/i18n'
import type { LiaisonSummaryPart } from '../../../../../shared/fork-workstreams/liaison-summary-types'

/** The three summary parts in display order. */
export const SUMMARY_PARTS: readonly LiaisonSummaryPart[] = ['whereThingsStand', 'next', 'risks']

export function summaryPartLabel(part: LiaisonSummaryPart): string {
  switch (part) {
    case 'whereThingsStand':
      return translate(
        'components.fork-workstreams.dashboard.summaryPartWhereThingsStand',
        'Where things stand'
      )
    case 'next':
      return translate('components.fork-workstreams.dashboard.summaryPartNext', 'Next')
    case 'risks':
      return translate('components.fork-workstreams.dashboard.summaryPartRisks', 'Risks')
  }
}
