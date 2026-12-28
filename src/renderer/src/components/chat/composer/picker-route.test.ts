import { describe, expect, it } from 'vitest'
import { providerLabel } from './picker-route'

describe('providerLabel', () => {
  it('names the provider-qualified routes the catalogs supply', () => {
    expect(providerLabel('openai/gpt-5.5')).toBe('OpenAI API')
    expect(providerLabel('openai-codex/gpt-5.5')).toBe('OpenAI Codex')
    expect(providerLabel('openrouter/openai/gpt-5.5')).toBe('OpenRouter')
  })

  it('keeps the pretty name when the prefix is a known route', () => {
    expect(providerLabel('openai/gpt-5.5', 'openai')).toBe('OpenAI API')
    expect(providerLabel('openrouter/openai/gpt-5.5', 'other')).toBe('OpenRouter')
  })

  it('names other providers from a catalog description matching the prefix', () => {
    // OMP supplies its provider slug as the choice description.
    expect(providerLabel('deepseek/deepseek-v4-pro', 'deepseek')).toBe('deepseek')
    expect(providerLabel('minimax-cn/MiniMax-M3', 'minimax-cn')).toBe('minimax-cn')
    expect(providerLabel('deepseek/deepseek-v4-pro', ' DeepSeek ')).toBe('DeepSeek')
  })

  it('does not guess when the description does not match the prefix', () => {
    expect(providerLabel('deepseek/deepseek-v4-pro', 'openai')).toBeUndefined()
    expect(providerLabel('deepseek/deepseek-v4-pro')).toBeUndefined()
    expect(providerLabel('deepseek/deepseek-v4-pro', '  ')).toBeUndefined()
  })

  it('does not guess a provider for bare or unknown routes', () => {
    expect(providerLabel('gpt-5.5')).toBeUndefined()
    expect(providerLabel('gpt-5.5', 'openai')).toBeUndefined()
    expect(providerLabel('anthropic/claude-sonnet')).toBeUndefined()
    expect(providerLabel('openai')).toBeUndefined()
    expect(providerLabel('')).toBeUndefined()
  })
})
