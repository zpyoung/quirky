import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { translate } from '@/i18n/i18n'
import { refreshLocalRuntimeCapabilities } from '@/runtime/local-runtime-capabilities'
import { Card, CardContent } from '../ui/card'
import { getChatCardAnswersSearchEntry } from './chat-card-answers-search'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSwitchRow } from './SettingsFormControls'

type ChatCardAnswersSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}

export function ChatCardAnswersSetting({
  settings,
  updateSettings,
  forceVisible = false
}: ChatCardAnswersSettingProps): React.JSX.Element {
  const enabled = settings.nativeChatViewReplies !== false
  const entry = getChatCardAnswersSearchEntry()

  async function toggle(): Promise<void> {
    await updateSettings({ nativeChatViewReplies: !enabled })
    // chats opened from here on ask this host's capabilities, which the switch just changed
    await refreshLocalRuntimeCapabilities()
  }

  return (
    <SearchableSetting
      {...entry}
      id="chat-card-answers"
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <Card>
        <CardContent>
          <SettingsSwitchRow
            label={entry.title}
            description={entry.description}
            checked={enabled}
            ariaLabel={translate(
              'components.settings.nativeChat.cardAnswersToggleLabel',
              'Toggle answers from cards'
            )}
            onChange={() => void toggle()}
          />
        </CardContent>
      </Card>
    </SearchableSetting>
  )
}
