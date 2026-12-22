import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearGitCapabilityStateForTests,
  withLocalGitCapabilityCacheForExecution
} from './git-capability-state'

describe('Git capability execution-host state', () => {
  beforeEach(() => {
    clearGitCapabilityStateForTests()
  })

  it('starts non-candidate capability work without an added async turn', async () => {
    let started = false
    const result = withLocalGitCapabilityCacheForExecution(async () => {
      started = true
      return 'done'
    })

    expect(started).toBe(true)
    await expect(result).resolves.toBe('done')
  })
})
