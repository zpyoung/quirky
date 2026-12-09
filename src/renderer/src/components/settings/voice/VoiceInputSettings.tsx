import { translate } from '@/i18n/i18n'
import type { SpeechModelManifest, VoiceSettings } from '../../../../../shared/speech/speech-types'
import { SettingsGroup } from '../SettingsGroup'
import { VoiceMicrophoneSetting } from './VoiceMicrophoneSetting'
import { VoiceSilenceStopSetting } from './VoiceSilenceStopSetting'

type VoiceInputSettingsProps = {
  voiceSettings: VoiceSettings
  readyModel: SpeechModelManifest | undefined
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

export function VoiceInputSettings({
  voiceSettings,
  readyModel,
  onUpdateVoiceSettings
}: VoiceInputSettingsProps): React.JSX.Element {
  const t = translate
  return (
    <SettingsGroup title={t('auto.components.settings.VoiceMicrophoneSetting.label', 'Microphone')}>
      <VoiceMicrophoneSetting
        voiceSettings={voiceSettings}
        readyModel={readyModel}
        onUpdateVoiceSettings={onUpdateVoiceSettings}
      />
      <VoiceSilenceStopSetting
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={onUpdateVoiceSettings}
      />
    </SettingsGroup>
  )
}
