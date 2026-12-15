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

describe('macOS speech support', () => {
  it('offers both local and cloud models on Apple silicon', () => {
    expect(getSupportedSpeechModels(models, 'darwin', 'arm64')).toEqual(models)
  })

  it('preserves a supported local model selection and clears an unknown one', () => {
    expect(getSupportedSpeechModelSelection('local', models, 'darwin', 'arm64')).toBe('local')
    expect(getSupportedSpeechModelSelection('missing', models, 'darwin', 'arm64')).toBe('')
  })

  it('offers only cloud models and clears a local model selection on Intel', () => {
    expect(getSupportedSpeechModels(models, 'darwin', 'x64').map(({ id }) => id)).toEqual([
      'cloud',
      'compatible'
    ])
    expect(getSupportedSpeechModelSelection('local', models, 'darwin', 'x64')).toBe('')
  })
})
