import { describe, expect, it } from 'vitest'
import {
  isSameOpenAiCompatibleEndpoint,
  openAiCompatibleTranscriptionUrl
} from './openai-compatible-endpoint'

describe('openAiCompatibleTranscriptionUrl', () => {
  it.each([
    'localhost',
    '127.42.1.9',
    '[::1]',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.2',
    '[fc00::1]',
    '[fdff::1]',
    'speech.local.'
  ])('allows local HTTP at %s', (host) => {
    expect(openAiCompatibleTranscriptionUrl(`http://${host}:8080/v1`)).toBe(
      `http://${host}:8080/v1/audio/transcriptions`
    )
  })

  it.each([
    'api.example.com',
    '127.0.0.1.example.com',
    'speech.local.example.com',
    '126.255.255.255',
    '172.15.255.255',
    '172.32.0.0',
    '192.169.0.1',
    '[fe80::1]',
    '[2001:db8::1]'
  ])('requires HTTPS at %s', (host) => {
    expect(() => openAiCompatibleTranscriptionUrl(`http://${host}`)).toThrow(/Use https:\/\//)
    expect(openAiCompatibleTranscriptionUrl(`https://${host}`)).toBe(
      `https://${host}/audio/transcriptions`
    )
  })
})

describe('isSameOpenAiCompatibleEndpoint', () => {
  const saved = 'https://api.groq.com/openai/v1'

  it('matches base URLs that differ only in form', () => {
    expect(isSameOpenAiCompatibleEndpoint(saved, ' https://api.groq.com/openai/v1/ ')).toBe(true)
    expect(isSameOpenAiCompatibleEndpoint(saved, 'https://api.groq.com/openai/v1///')).toBe(true)
    expect(
      isSameOpenAiCompatibleEndpoint(saved, 'https://api.groq.com/openai/v1/audio/transcriptions')
    ).toBe(true)
  })

  it('rejects a different endpoint', () => {
    expect(isSameOpenAiCompatibleEndpoint(saved, 'https://api.mistral.ai/v1')).toBe(false)
  })

  it('rejects invalid URLs without throwing', () => {
    expect(isSameOpenAiCompatibleEndpoint(saved, 'api.groq.com/openai/v1')).toBe(false)
    expect(isSameOpenAiCompatibleEndpoint('', '')).toBe(false)
  })
})
