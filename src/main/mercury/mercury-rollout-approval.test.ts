import { describe, expect, it } from 'vitest'
import {
  mercuryRolloutApproval,
  mercuryRolloutStage,
  parseMercuryRolloutApproval
} from './mercury-rollout-approval'

const APPROVAL = {
  releaseTag: 'mercury-v0.3.0',
  stage: 'default',
  decision: 'https://github.com/zpyoung/quirky/issues/1007#issuecomment-7671488604'
}
const PINNED = { tag: 'mercury-v0.3.0' }

describe('Mercury rollout approval', () => {
  it('ships with no approval, so the rollout stays a preview that runs nothing', () => {
    expect(mercuryRolloutApproval(PINNED)).toBeNull()
    expect(mercuryRolloutStage(null)).toBe('preview')
  })

  it('counts an approval only for the release this build pins', () => {
    expect(parseMercuryRolloutApproval(APPROVAL, PINNED)).toEqual(APPROVAL)
    expect(parseMercuryRolloutApproval(APPROVAL, { tag: 'mercury-v0.4.0' })).toBeNull()
    expect(parseMercuryRolloutApproval(APPROVAL, null)).toBeNull()
  })

  it('drops an approval without a linked owner decision or with an unknown stage', () => {
    for (const broken of [
      { ...APPROVAL, decision: 'https://example.com/approved' },
      { ...APPROVAL, stage: 'everyone' },
      { ...APPROVAL, extra: true },
      'mercury-v0.3.0'
    ]) {
      expect(parseMercuryRolloutApproval(broken, PINNED)).toBeNull()
    }
  })

  it('makes Mercury the default only for a default-stage approval', () => {
    expect(mercuryRolloutStage({ ...APPROVAL, stage: 'default' })).toBe('default')
    expect(mercuryRolloutStage({ ...APPROVAL, stage: 'preview' })).toBe('preview')
  })
})
