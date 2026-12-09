import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import {
  addExpoTwoWayAudioEventListener,
  hasNativeSpeech,
  speechAvailability,
  speechDownload,
  type SpeechAvailabilityStatus
} from '@quirky/expo-two-way-audio'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import type { DictationEnginePreference } from '../mobile-web-shell/bridge/bridge-speech-verbs'
import { isSpeechBusyError } from '../platform/speech/native-speech'
import { onDeviceSpeechLocale } from '../platform/speech/on-device-speech-locale'
import {
  DEFAULT_DICTATION_ENGINE_PREFERENCE,
  loadDictationEnginePreference,
  saveDictationEnginePreference
} from '../storage/dictation-engine-preference'
import { colors } from '../theme/mobile-theme'
import { voiceSettingsStyles as styles } from './voice-settings-styles'

type PhoneSpeech =
  | { status: SpeechAvailabilityStatus | 'checking' }
  | { status: 'downloading'; progress: number }

const ENGINE_SEGMENTS = [
  { value: 'automatic', label: 'Automatic' },
  { value: 'phone', label: 'Phone' },
  { value: 'computer', label: 'Computer' }
] as const

function phoneStatusText(phone: PhoneSpeech | null): string | undefined {
  switch (phone?.status) {
    case undefined:
      return undefined
    case 'checking':
      return 'Checking…'
    case 'ready':
      return 'Ready on this phone'
    case 'needs-download':
      return 'Needs a language download'
    case 'downloading':
      return `Downloading… ${Math.round(phone.progress * 100)}%`
    case 'unsupported':
      return 'Not available on this phone'
  }
}

// The OS reports no size up front; these were measured for en-US only, so other languages show none.
const PHONE_SPEECH_EN_DOWNLOAD_MB: Partial<Record<typeof Platform.OS, number>> = {
  ios: 450,
  android: 65
}

function downloadSizeText(locale: string): string | undefined {
  const size = /^en(-|$)/i.test(locale) ? PHONE_SPEECH_EN_DOWNLOAD_MB[Platform.OS] : undefined
  return size === undefined ? undefined : `About ${size} MB`
}

const PHONE_SPEECH_RECHECK_MS = 3_000

// A shell built before on-device speech has nothing to choose between.
export function voiceTranscribeOnShown(): boolean {
  return hasNativeSpeech()
}

/** Where dictation is transcribed: this phone, the paired computer, or the phone when it can. */
export function VoiceTranscribeOnSection() {
  const [preference, setPreference] = useState<DictationEnginePreference>(
    DEFAULT_DICTATION_ENGINE_PREFERENCE
  )
  const [phone, setPhone] = useState<PhoneSpeech | null>(null)
  // Progress events and the download's promise arrive apart; a late event must not reopen a finished download.
  const downloadingRef = useRef(false)
  const supported = voiceTranscribeOnShown()

  // A busy speech service is asked again while this screen is open; it is never read as unsupported.
  const readPhone = useCallback(async () => {
    try {
      const available = await speechAvailability(onDeviceSpeechLocale())
      setPhone({ status: available.status })
    } catch (error) {
      setPhone({ status: isSpeechBusyError(error) ? 'checking' : 'unsupported' })
    }
  }, [])

  useEffect(() => {
    if (phone?.status !== 'checking') {
      return
    }
    const recheck = setTimeout(() => void readPhone(), PHONE_SPEECH_RECHECK_MS)
    return () => clearTimeout(recheck)
  }, [phone, readPhone])

  useEffect(() => {
    if (!supported) {
      return
    }
    void loadDictationEnginePreference().then(setPreference)
    void readPhone()
    const progress = addExpoTwoWayAudioEventListener('onSpeechDownloadProgress', (event) => {
      if (!downloadingRef.current) {
        return
      }
      setPhone({ status: 'downloading', progress: Math.min(1, Math.max(0, event.fraction)) })
    })
    return () => progress.remove()
  }, [readPhone, supported])

  if (!supported) {
    return null
  }

  const choose = (next: DictationEnginePreference) => {
    setPreference(next)
    void saveDictationEnginePreference(next).catch(() => {})
  }

  const download = () => {
    if (downloadingRef.current) {
      return
    }
    downloadingRef.current = true
    setPhone({ status: 'downloading', progress: 0 })
    void speechDownload(onDeviceSpeechLocale())
      .catch(() => false)
      .then(() => {
        downloadingRef.current = false
        return readPhone()
      })
  }

  const downloadSize = downloadSizeText(onDeviceSpeechLocale())
  const downloadTitle = 'Download for this phone'
  const showDownload = phone?.status === 'needs-download' || phone?.status === 'downloading'

  return (
    <>
      <Text style={[styles.groupHeading, styles.inputGroupGap]}>TRANSCRIBE ON</Text>
      <View style={[styles.section, styles.sectionTopGap]}>
        <View style={styles.row}>
          <View style={styles.rowContent}>
            <Text style={styles.rowLabel}>Transcribe on</Text>
            <Text style={styles.rowSublabel}>
              {phoneStatusText(phone) ?? 'Automatic uses this phone when it can.'}
            </Text>
          </View>
          <MobileSegmentedControl
            segments={ENGINE_SEGMENTS}
            selected={preference}
            onSelect={choose}
            testIDPrefix="voice-engine-"
          />
        </View>
        {showDownload ? (
          <>
            <View style={styles.separator} />
            <Pressable
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              accessibilityRole="button"
              accessibilityLabel={
                downloadSize ? `${downloadTitle}, ${downloadSize}` : downloadTitle
              }
              disabled={phone?.status === 'downloading'}
              onPress={download}
            >
              <View style={styles.rowContent}>
                <Text style={[styles.rowLabel, { color: colors.accent }]}>{downloadTitle}</Text>
                {downloadSize ? <Text style={styles.rowSublabel}>{downloadSize}</Text> : null}
              </View>
            </Pressable>
          </>
        ) : null}
      </View>
    </>
  )
}
