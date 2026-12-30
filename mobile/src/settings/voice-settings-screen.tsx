import type { ComponentProps } from 'react'
import { VoiceSettingsView } from './voice-settings-view'
import { VoiceTranscribeOnSection } from './voice-transcribe-on-section'

export default function VoiceSettingsScreen(
  props: Omit<ComponentProps<typeof VoiceSettingsView>, 'transcription'>
) {
  return <VoiceSettingsView {...props} transcription={<VoiceTranscribeOnSection />} />
}
