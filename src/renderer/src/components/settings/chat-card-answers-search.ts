import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'

export const getChatCardAnswersSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-card-answers',
  title: translate('components.settings.nativeChat.cardAnswersTitle', 'Answers from cards'),
  description: translate(
    'components.settings.nativeChat.cardAnswersCopy',
    "Answer an agent's question with the buttons and forms on its card. When this is off, cards are read-only and you reply in a message."
  )
}))
