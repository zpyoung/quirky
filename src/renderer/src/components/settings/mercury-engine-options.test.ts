import { describe, expect, it } from 'vitest'
import { mercuryEngineOptions } from './mercury-engine-options'

describe('mercuryEngineOptions', () => {
  it('lists Claude first and Mercury as a preview until Mercury is the approved default', () => {
    for (const stage of ['preview', undefined] as const) {
      expect(mercuryEngineOptions(stage)).toEqual([
        { value: 'claude', label: 'Claude' },
        { value: 'mercury', label: 'Mercury (preview)' }
      ])
    }
  })

  it('lists Mercury first as recommended at default, with Claude still offered', () => {
    expect(mercuryEngineOptions('default')).toEqual([
      { value: 'mercury', label: 'Mercury (recommended)' },
      { value: 'claude', label: 'Claude' }
    ])
  })
})
