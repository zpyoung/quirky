import { describe, expect, it } from 'vitest'
import { consultLeadLabel } from './consult-lead-label'

describe('consultLeadLabel', () => {
  it('names a Claude lead by its model family, whether picked as an alias or a dated id', () => {
    expect(consultLeadLabel('claude', 'opus')).toBe('Opus')
    expect(consultLeadLabel('claude', 'claude-sonnet-5-5')).toBe('Sonnet')
  })

  it('falls back to the short model id, then to the harness when the model is unknown', () => {
    expect(consultLeadLabel('omp', 'openai/gpt-6-luna')).toBe('gpt-6-luna')
    expect(consultLeadLabel('claude', undefined)).toBe('Claude')
  })
})
