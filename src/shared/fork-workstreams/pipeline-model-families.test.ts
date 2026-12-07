import { describe, expect, it } from 'vitest'
import {
  BUILT_IN_TIER_DEFAULTS,
  resolveModelFamily,
  resolveTierCandidates
} from './pipeline-model-families'

describe('resolveModelFamily', () => {
  it('resolves explicit model strings across all supported families', () => {
    expect(resolveModelFamily('omp', 'claude-sonnet-4-5')).toBe('claude')
    expect(resolveModelFamily('pi', 'opus')).toBe('claude')
    expect(resolveModelFamily('opencode', 'sonnet')).toBe('claude')
    expect(resolveModelFamily('cursor', 'haiku')).toBe('claude')
    expect(resolveModelFamily('omp', 'anthropic/claude-opus-4-6')).toBe('claude')

    expect(resolveModelFamily('omp', 'gpt-5.4')).toBe('openai')
    expect(resolveModelFamily('omp', 'o1-preview')).toBe('openai')
    expect(resolveModelFamily('omp', 'o3-mini')).toBe('openai')
    expect(resolveModelFamily('omp', 'o4-mini')).toBe('openai')
    expect(resolveModelFamily('omp', 'codex-mini')).toBe('openai')
    expect(resolveModelFamily('omp', 'openai/gpt-5.6-terra')).toBe('openai')

    expect(resolveModelFamily('antigravity', 'gemini-2.5-pro')).toBe('gemini')
    expect(resolveModelFamily('omp', 'grok-4.7')).toBe('grok')
    expect(resolveModelFamily('omp', 'deepseek-r1')).toBe('deepseek')
    expect(resolveModelFamily('omp', 'qwen3-coder')).toBe('qwen')
    expect(resolveModelFamily('omp', 'mistral-large-latest')).toBe('mistral')
    expect(resolveModelFamily('omp', 'kimi-k2')).toBe('kimi')
  })

  it('prefers explicit model over defaultModel and agent harness', () => {
    expect(resolveModelFamily('omp', 'gpt-5.4', 'claude-sonnet-4')).toBe('openai')
    expect(resolveModelFamily('omp', null, 'claude-sonnet-4')).toBe('claude')
  })

  it('uses single-provider harness defaults and returns unknown for indeterminable multi-provider harnesses', () => {
    expect(resolveModelFamily('claude')).toBe('claude')
    expect(resolveModelFamily('codex')).toBe('openai')
    expect(resolveModelFamily('gemini')).toBe('gemini')
    expect(resolveModelFamily('grok')).toBe('grok')

    expect(resolveModelFamily('omp')).toBe('unknown')
    expect(resolveModelFamily('pi')).toBe('unknown')
    expect(resolveModelFamily('opencode')).toBe('unknown')
    expect(resolveModelFamily('opencode2')).toBe('unknown')
    expect(resolveModelFamily('cursor')).toBe('unknown')
    expect(resolveModelFamily('cursor', 'auto')).toBe('unknown')
    expect(resolveModelFamily('antigravity')).toBe('unknown')
  })
})

describe('resolveTierCandidates', () => {
  it('filters built-in tier defaults to enabled agents in order', () => {
    expect(BUILT_IN_TIER_DEFAULTS.cheap.length).toBeGreaterThan(0)
    expect(BUILT_IN_TIER_DEFAULTS.strong.length).toBeGreaterThan(0)

    const cheap = resolveTierCandidates('cheap', ['grok', 'codex'])
    expect(cheap.map((c) => c.agent)).toEqual(['codex', 'grok'])

    const strong = resolveTierCandidates('strong', ['claude'])
    expect(strong.map((c) => c.agent)).toEqual(['claude'])
  })

  it('applies pipelineTierOverrides for the overridden tier and filters to enabled agents', () => {
    const overrides = {
      cheap: [
        { agent: 'omp' as const, model: 'deepseek-r1' },
        { agent: 'gemini' as const, model: 'gemini-2.5-flash' }
      ]
    }
    const cheap = resolveTierCandidates('cheap', ['gemini', 'claude'], overrides)
    expect(cheap).toEqual([{ agent: 'gemini', model: 'gemini-2.5-flash' }])

    const strong = resolveTierCandidates('strong', ['claude'], overrides)
    expect(strong.map((c) => c.agent)).toEqual(['claude'])
  })
})
