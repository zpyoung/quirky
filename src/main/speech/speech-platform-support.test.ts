import { describe, expect, it } from 'vitest'
import type { SpeechModelManifest } from '../../shared/speech/speech-types'
import {
  getSupportedSpeechModelSelection,
  getSupportedSpeechModels
} from './speech-platform-support'

const models: SpeechModelManifest[] = [
  {
    id: 'local',
    label: 'Local',
    provider: 'local',
    type: 'whisper',
    language: 'en',
    languages: ['en'],
    sampleRate: 16000,
    streaming: false
  },
  {
    id: 'cloud',
    label: 'Cloud',
    provider: 'openai',
    type: 'openai',
    language: 'en',
    languages: ['en'],
    sampleRate: 16000,
    streaming: false
  },
  {
    id: 'compatible',
    label: 'Compatible',
    provider: 'openai-compatible',
    type: 'openai',
    language: 'en',
    languages: ['en'],
    sampleRate: 16000,
    streaming: false
  }
]

describe.each(['arm64', 'x64'])('macOS %s speech support', (arch) => {
  it('offers both local and cloud models', () => {
    expect(getSupportedSpeechModels(models, 'darwin', arch)).toEqual(models)
  })

  it('preserves a supported local model selection and clears an unknown one', () => {
    expect(getSupportedSpeechModelSelection('local', models, 'darwin', arch)).toBe('local')
    expect(getSupportedSpeechModelSelection('missing', models, 'darwin', arch)).toBe('')
  })
})
