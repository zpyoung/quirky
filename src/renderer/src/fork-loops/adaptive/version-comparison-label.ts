import { translate } from '@/i18n/i18n'
import type { PairwiseOutcome } from '../../../../shared/fork-loops/rubric-pairwise'

export function versionComparisonLabel(result: PairwiseOutcome): string {
  switch (result) {
    case 'candidate':
      return translate('fork.loops.adaptive.comparison.newer', 'Better than the earlier version')
    case 'incumbent':
      return translate('fork.loops.adaptive.comparison.earlier', 'The earlier version is better')
    case 'tie':
      return translate('fork.loops.adaptive.comparison.tie', 'Neither version is better')
    case 'mixed':
      return translate('fork.loops.adaptive.comparison.mixed', 'Each version is better in part')
    case 'inconclusive':
      return translate(
        'fork.loops.adaptive.comparison.inconclusive',
        'No clear preference between the versions'
      )
  }
}
