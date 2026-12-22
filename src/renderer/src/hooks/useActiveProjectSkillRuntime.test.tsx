import { describe, expect, it } from 'vitest'
import { shouldUseLocalSkillFreshness } from './useActiveProjectSkillRuntime'

describe('shouldUseLocalSkillFreshness', () => {
  it('limits local freshness to resolved host runtimes', () => {
    expect(shouldUseLocalSkillFreshness({ kind: 'local' })).toBe(true)
    expect(
      shouldUseLocalSkillFreshness({ kind: 'environment', environmentId: 'ssh-production' })
    ).toBe(false)
    expect(shouldUseLocalSkillFreshness(null)).toBe(false)
  })
})
