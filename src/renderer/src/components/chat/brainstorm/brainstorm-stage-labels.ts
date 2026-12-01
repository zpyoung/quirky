import { translate } from '@/i18n/i18n'
import type { Stage } from '../../../../../shared/agent-session-brainstorm/brainstorm-steps'

/** A stage as the rail names it. */
export function brainstormStageLabel(stage: Stage): string {
  switch (stage) {
    case 'context':
      return translate('components.chat.brainstorm.stageContext', 'Context')
    case 'gray-areas':
      return translate('components.chat.brainstorm.stageGrayAreas', 'Gray areas')
    case 'questions':
      return translate('components.chat.brainstorm.stageQuestions', 'Questions')
    case 'approaches':
      return translate('components.chat.brainstorm.stageApproaches', 'Approaches')
    case 'ux-review':
      return translate('components.chat.brainstorm.stageUxReview', 'UX review')
    case 'design':
      return translate('components.chat.brainstorm.stageDesign', 'Design')
    case 'spec':
      return translate('components.chat.brainstorm.stageSpec', 'Spec')
    case 'hand-off':
      return translate('components.chat.brainstorm.stageHandOff', 'Hand-off')
  }
}
