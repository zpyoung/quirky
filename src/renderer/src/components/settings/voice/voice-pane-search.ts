import type { SettingsSearchEntry } from '../settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../settings-search-keywords'
import { catalog, catalogEntry } from '../settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { isWebClientLocation } from '@/lib/web-client-location'

export const VOICE_SETTING_ANCHORS = {
  mode: 'voice-dictation-mode',
  language: 'voice-dictation-language',
  spokenReplies: 'voice-spoken-chat-replies',
  speechModel: 'voice-speech-model'
} as const

// The OpenAI key row shows only on the Cloud tab once a key is saved, so the result lands on the model card.
export const getOpenaiTranscriptionSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.voice.pane.search.', {
    targetSectionId: VOICE_SETTING_ANCHORS.speechModel,
    title: ['ffaa3efe7c', 'OpenAI transcription'],
    description: [
      'dcc7846641',
      'Configure the OpenAI API key used for cloud speech-to-text models.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '3d8b853963': 'speech',
      '10d45a9fce': 'stt',
      '04c25a6fb0': 'openai',
      '2d206de105': 'api key',
      f6e0dfa61c: 'cloud',
      '322d457a0d': 'transcription'
    }
  })
)

export const getVoicePaneSearchEntries = catalog('auto.components.settings.voice.pane.search.', [
  {
    title: ['dictationTitle', 'Dictation'],
    description: ['698376a38d', 'Master toggle for voice dictation features.'],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      '3d8b853963': 'speech',
      e360027a65: 'microphone',
      '10d45a9fce': 'stt'
    }
  },
  {
    title: ['shortcutTitle', 'Shortcut'],
    description: ['shortcutDescription', 'The key that starts dictation.'],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      shortcutKeyword: 'keyboard'
    }
  },
  {
    targetSectionId: VOICE_SETTING_ANCHORS.mode,
    title: ['d0c230c061', 'Dictation mode'],
    description: ['748b33e531', 'Toggle or hold-to-talk dictation behavior.'],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      d86f5600da: 'mode',
      '6fa48bcd41': 'toggle',
      '064a9bd94a': 'hold',
      '931b1a9e53': 'push to talk'
    }
  },
  {
    title: ['microphoneTitle', 'Microphone'],
    description: ['microphoneDescription', 'Choose which input device voice dictation uses.'],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      e360027a65: 'microphone',
      micInput: 'input',
      micDevice: 'device',
      micAirpods: 'airpods',
      micDefault: 'system default'
    }
  },
  {
    targetSectionId: VOICE_SETTING_ANCHORS.language,
    title: ['9d83747eae', 'Dictation language'],
    description: [
      'dictationLanguageDescription',
      'Tell the speech model which language you speak.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      dictationLanguageKeyword: 'language',
      '10d45a9fce': 'stt'
    }
  },
  {
    title: ['vocabularyTitle', 'Vocabulary'],
    description: [
      'vocabularyDescription',
      'Names and code terms dictation spells your way, for you or for one repo.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      vocabularyKeyword: 'dictionary'
    }
  },
  {
    title: ['c7a7eaa0da', 'Remove filler words'],
    description: [
      'fillerWordsDescription',
      'Drop “um”, “uh” and similar sounds from dictated text.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      fillerWordsKeyword: 'filler words'
    }
  },
  () =>
    !isWebClientLocation()
      ? [
          {
            targetSectionId: VOICE_SETTING_ANCHORS.spokenReplies,
            title: translate('components.settings.voice.spokenReplies', 'Spoken chat replies'),
            description: translate(
              'components.settings.voice.spokenRepliesDescription',
              'Read the reply to a dictated message aloud while its native chat is in front. Uses a voice on this device.'
            ),
            keywords: [
              ...translateSearchKeyword(
                'auto.components.settings.voice.pane.search.7640ed9848',
                'voice'
              ),
              ...translateSearchKeyword(
                'auto.components.settings.voice.pane.search.089d31a45b',
                'dictation'
              ),
              ...translateSearchKeyword(
                'components.settings.voice.spokenRepliesKeyword',
                'playback'
              )
            ]
          }
        ]
      : [],
  {
    title: ['components.settings.voice.cleanup.label', 'AI cleanup'],
    description: [
      'cleanupDescription',
      'Fix punctuation, numbers and spoken corrections with your agent before text lands.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      cleanupKeyword: 'correction word',
      cleanupScratchKeyword: 'scratch that'
    }
  },
  {
    title: ['silenceStopTitle', 'Stop after silence'],
    description: [
      'silenceStopDescription',
      'Choose how long dictation keeps listening when you stop talking.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      silenceStopKeyword: 'silence'
    }
  },
  {
    title: ['keepLoadedTitle', 'Keep model loaded'],
    description: [
      'modelUnloadDescription',
      'Choose when the on-device speech model is unloaded from memory.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '080202facb': 'model',
      modelUnloadKeyword: 'unload',
      modelMemoryKeyword: 'memory'
    }
  },
  {
    title: ['auto.components.settings.VoicePane.speechGpuLabel', 'Use GPU'],
    description: [
      'components.settings.voice.gpu.description',
      'Turn off if dictation freezes your computer.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '089d31a45b': 'dictation',
      gpuKeyword: 'graphics card'
    }
  },
  getOpenaiTranscriptionSearchEntry,
  {
    title: ['7f5a2416a6', 'Speech model'],
    description: [
      '56defcd6c3',
      'Select a local or cloud speech-to-text model to use for dictation.'
    ],
    keywords: {
      '7640ed9848': 'voice',
      '080202facb': 'model',
      '3d8b853963': 'speech',
      '10d45a9fce': 'stt',
      b9dee49cd7: 'download',
      '04c25a6fb0': 'openai',
      '2d206de105': 'api key',
      f6e0dfa61c: 'cloud'
    }
  }
])
