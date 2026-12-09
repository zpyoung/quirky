import { describe, expect, it, vi } from 'vitest'
import { stat } from 'node:fs/promises'
import { probeRecoveredStartupCwdDirectory } from './startup-cwd-directory-exists'

vi.mock('node:fs/promises', () => ({ stat: vi.fn() }))

describe('recovered folder evidence', () => {
  it.each([
    ['ENOENT', false],
    ['ENOTDIR', false],
    ['EACCES', null],
    ['EIO', null]
  ] as const)('%s produces %s rather than guessing absence', async (code, verdict) => {
    vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error(code), { code }))
    expect(await probeRecoveredStartupCwdDirectory('/saved')).toBe(verdict)
  })
})
