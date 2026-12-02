import { translate } from '@/i18n/i18n'
import type { BrainstormEvent } from '../../../../../shared/agent-session-brainstorm/brainstorm-events'

/** The compact row an owner action shows in the transcript in place of the envelope the agent got. */
export function brainstormEventSummary(event: BrainstormEvent): string {
  switch (event.kind) {
    case 'brainstorm-start':
      return translate('components.chat.brainstorm.eventStart', 'Brainstorm: started')
    case 'submit':
      return translate(
        'components.chat.brainstorm.eventSubmit',
        'Brainstorm: answered step {{step}}',
        {
          step: event.stepId
        }
      )
    case 'comment':
      return translate('components.chat.brainstorm.eventComment', 'Brainstorm: commented')
    case 'edit-request':
      return translate(
        'components.chat.brainstorm.eventEditRequest',
        'Brainstorm: asked to change a decision'
      )
    case 'edit-decision':
      return event.payload.decision === 'confirm'
        ? translate(
            'components.chat.brainstorm.eventEditConfirmed',
            'Brainstorm: confirmed the change'
          )
        : translate(
            'components.chat.brainstorm.eventEditCancelled',
            'Brainstorm: cancelled the change'
          )
    case 'continue':
      return translate(
        'components.chat.brainstorm.eventContinue',
        'Brainstorm: continued without the rest of the research'
      )
    case 'brainstorm-reminder':
      return translate(
        'components.chat.brainstorm.eventReminder',
        'Brainstorm: reminded the agent to post a step'
      )
    case 'brainstorm-resume':
      return translate('components.chat.brainstorm.eventResume', 'Brainstorm: resumed')
    case 'brainstorm-handoff':
      return translate('components.chat.brainstorm.eventHandOff', 'Brainstorm: handed off')
  }
}
