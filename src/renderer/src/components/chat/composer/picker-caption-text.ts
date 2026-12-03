import { translate } from '@/i18n/i18n'
import type {
  EffortChangeNotice,
  SettingCaptionKind
} from '../../../../../shared/native-chat-picker-rules'

/** The picker caption a shared rule chose, in the UI language. */
export function settingCaptionText(kind: SettingCaptionKind): string {
  switch (kind) {
    case 'available-after-session-start':
      return translate(
        'components.chat.composer.captionAvailableAfterStart',
        'Available once the session starts'
      )
    case 'set-when-session-starts':
      return translate(
        'components.chat.composer.captionSetWhenSessionStarts',
        'Set when the session starts'
      )
    case 'unconfirmed':
      return translate('components.chat.composer.captionUnconfirmed', 'Sent, not confirmed')
    case 'unreported':
      return translate('components.chat.composer.captionUnreported', 'Not reported')
    case 'not-available':
      return translate('components.chat.composer.captionNotAvailable', 'Not available right now')
  }
}

/** An effort the user did not pick, in the UI language. */
export function effortChangeNoticeText({ effort, model }: EffortChangeNotice): string {
  return model === null
    ? translate(
        'components.chat.composer.effortChangedForThisModel',
        'Effort is {{effort}} for this model',
        {
          effort
        }
      )
    : translate('components.chat.composer.effortChanged', 'Effort is {{effort}} for {{model}}', {
        effort,
        model
      })
}
