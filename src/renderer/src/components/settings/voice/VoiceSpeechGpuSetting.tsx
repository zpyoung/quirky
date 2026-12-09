import { translate } from '@/i18n/i18n'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import { SettingsSwitchRow } from '../SettingsFormControls'

type VoiceSpeechGpuSettingProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

export function VoiceSpeechGpuSetting({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceSpeechGpuSettingProps): React.JSX.Element {
  const t = translate
  const gpuOn = voiceSettings.speechGpu !== 'off'
  return (
    <SettingsSwitchRow
      label={t('auto.components.settings.VoicePane.speechGpuLabel', 'Use GPU')}
      description={t(
        'components.settings.voice.gpu.description',
        'Turn off if dictation freezes your computer.'
      )}
      checked={gpuOn}
      onChange={() => onUpdateVoiceSettings({ speechGpu: gpuOn ? 'off' : 'auto' })}
    />
  )
}
