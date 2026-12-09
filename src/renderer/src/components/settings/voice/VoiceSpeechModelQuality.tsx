import { translate } from '@/i18n/i18n'
import type { SpeechModelQuality } from '../../../../../shared/speech/models/speech-model-quality'

export function VoiceSpeechModelQuality({
  quality
}: {
  quality: SpeechModelQuality
}): React.JSX.Element {
  const t = translate
  if (quality.kind !== 'rated') {
    return (
      <span className="block leading-snug text-muted-foreground">
        {quality.kind === 'unsupported'
          ? t('components.settings.voice.quality.unsupported', 'Doesn’t support your language')
          : t('components.settings.voice.quality.unmeasured', 'Not measured')}
      </span>
    )
  }
  const word = [
    t('components.settings.voice.quality.poor', 'Poor'),
    t('components.settings.voice.quality.fair', 'Fair'),
    t('components.settings.voice.quality.good', 'Good'),
    t('components.settings.voice.quality.veryGood', 'Very good'),
    t('components.settings.voice.quality.excellent', 'Excellent')
  ][quality.tier - 1]
  return <span>{word}</span>
}
