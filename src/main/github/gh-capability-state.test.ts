import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn()
}))

vi.mock('../git/runner', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

import {
  clearGhCapabilityStateForTests,
  getGhMultiAccountCapability,
  invalidateGhMultiAccountCapability
} from './gh-capability-state'

describe('gh-capability-state', () => {
  beforeEach(() => {
    clearGhCapabilityStateForTests()
    ghExecFileAsyncMock.mockReset()
  })

  afterEach(() => {
    clearGhCapabilityStateForTests()
  })

  it('reports supported when help lists --user', async () => {
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: 'Usage: gh auth token [--user login]',
      stderr: ''
    })
    await expect(getGhMultiAccountCapability()).resolves.toBe('supported')
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['auth', 'token', '--help'],
      expect.objectContaining({ timeout: 10_000 }),
      expect.objectContaining({ onTerminationPending: expect.any(Function) })
    )
  })

  it('reports unsupported when help omits --user', async () => {
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: 'Usage: gh auth token',
      stderr: ''
    })
    await expect(getGhMultiAccountCapability({})).resolves.toBe('unsupported')
  })

  it('caches per runtime and invalidates on request', async () => {
    ghExecFileAsyncMock.mockResolvedValue({
      stdout: 'Usage: gh auth token [--user login]',
      stderr: ''
    })
    await getGhMultiAccountCapability({})
    await getGhMultiAccountCapability({})
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)

    invalidateGhMultiAccountCapability({})
    await getGhMultiAccountCapability({})
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })
})
