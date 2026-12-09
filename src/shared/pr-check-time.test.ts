import { describe, expect, it } from 'vitest'
import { checkRunTimes, commitStatusTimes, normalizeCheckTimestamp } from './pr-check-time'

describe('pr check run times', () => {
  it('drops the zero-date sentinel and non-strings', () => {
    expect(normalizeCheckTimestamp('0001-01-01T00:00:00Z')).toBeUndefined()
    expect(normalizeCheckTimestamp(null)).toBeUndefined()
    expect(normalizeCheckTimestamp('2026-12-01T10:00:00Z')).toBe('2026-12-01T10:00:00Z')
  })

  it('keeps only the times a check actually has', () => {
    expect(checkRunTimes('2026-12-01T10:00:00Z', undefined)).toEqual({
      startedAt: '2026-12-01T10:00:00Z'
    })
  })

  it('dates a finished commit status by when it was posted and leaves pending ones undated', () => {
    expect(commitStatusTimes('completed', '2026-12-01T10:00:00Z')).toEqual({
      completedAt: '2026-12-01T10:00:00Z'
    })
    expect(commitStatusTimes('queued', '2026-12-01T10:00:00Z')).toEqual({})
  })
})
