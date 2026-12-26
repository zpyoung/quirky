import { translate } from '@/i18n/i18n'
import type { RubricEvidenceKind } from '../../../../shared/fork-loops/rubric-assessment'

export function rubricSourceLabel(source: RubricEvidenceKind): string {
  switch (source) {
    case 'diff':
      return translate('fork.loops.adaptive.rubric.source.diff', 'The changes')
    case 'text':
      return translate('fork.loops.adaptive.rubric.source.text', 'A file')
    case 'test-report':
      return translate('fork.loops.adaptive.rubric.source.testReport', 'Output of the checks')
    case 'screenshot':
      return translate('fork.loops.adaptive.rubric.source.screenshot', 'A screenshot')
  }
}
