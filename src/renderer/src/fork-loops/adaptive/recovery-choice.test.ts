import { describe, expect, it } from 'vitest'
import type { LoopCheckpointPolicy } from '../../../../shared/fork-loops/loop-checkpoint-policy'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import { adaptiveConfigFromDraft } from './adaptive-config-from-draft'
import { adaptiveDraftFrom, createAdaptiveDraft, type AdaptiveDraft } from './adaptive-draft-state'

const STORED: LoopCheckpointPolicy = {
  version: 1,
  explorationIterations: 5,
  recovery: 'automatic',
  outputs: ['out', 'score.txt']
}

function build(fields: Partial<AdaptiveDraft>, stored: Partial<LoopConfig> = {}) {
  return adaptiveConfigFromDraft(
    { ...createAdaptiveDraft(), enabled: true, checks: 'pnpm test', ...fields },
    { isQueue: false, stored }
  )
}

describe('the settings a goal is built with', () => {
  it('says nothing about results, sessions or limits until someone sets them', () => {
    expect(Object.keys(build({}))).toEqual(['adaptive'])
  })

  it.each(['ask', 'automatic'] as const)('goes back with %s', (recovery) => {
    expect(build({ recovery, worseIterations: '0' })).toMatchObject({
      checkpoints: { version: 1, recovery, explorationIterations: 0 }
    })
  })

  it('keeps every stored value it does not change', () => {
    const stored = {
      budget: { maxResets: 0, maxConcurrency: 2, required: ['time' as const] },
      checkpoints: STORED,
      resetApproval: 'ask' as const
    }
    expect(build(adaptiveDraftFieldsOf(stored), stored)).toMatchObject(stored)
  })

  it('leaves a limit out when its field is empty, never as zero', () => {
    const stored = { budget: { maxResets: 3, maxConcurrency: 2, required: ['time' as const] } }
    expect(build({ maxResets: '', maxConcurrency: ' ' }, stored)).toMatchObject({
      budget: { required: ['time'] }
    })
    expect(build({ maxResets: '', maxConcurrency: '' })).not.toHaveProperty('budget')
  })

  it('names each value that can not be used', () => {
    const built = build({
      recovery: 'ask',
      worseIterations: '',
      keepOutputs: '../secret',
      maxResets: '-1',
      maxConcurrency: '0'
    })
    expect('errors' in built && [...built.errors].toSorted()).toEqual([
      'keepOutputs',
      'maxConcurrency',
      'maxResets',
      'worseIterations'
    ])
  })
})

function adaptiveDraftFieldsOf(stored: Partial<LoopConfig>): Partial<AdaptiveDraft> {
  const { recovery, worseIterations, keepOutputs, asksBeforeReset, maxResets, maxConcurrency } =
    adaptiveDraftFrom(null, stored)
  return { recovery, worseIterations, keepOutputs, asksBeforeReset, maxResets, maxConcurrency }
}
