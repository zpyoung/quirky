import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followLatestRelease } from './managed-runtime-latest-release'

const pin = (version: string) => ({
  version,
  url: `https://example.test/${version}`,
  archiveSha256: 'a'.repeat(64),
  archiveBytes: 1,
  format: 'file' as const,
  members: [{ path: 'agent', sha256: 'a'.repeat(64), bytes: 1 }]
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('keeps the previous release when a lookup finds none and waits five minutes after a failure', async () => {
  const fetchLatest = vi
    .fn()
    .mockResolvedValueOnce(pin('1.0'))
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('rate limited'))
    .mockResolvedValue(pin('2.0'))
  const follow = followLatestRelease(fetchLatest)

  await follow.refreshPin()
  vi.advanceTimersByTime(61 * 60_000)
  await follow.refreshPin()
  expect(follow.pin()?.version).toBe('1.0')

  vi.advanceTimersByTime(5 * 60_000)
  await expect(follow.refreshPin()).rejects.toThrow('rate limited')
  await follow.refreshPin()
  expect(fetchLatest).toHaveBeenCalledTimes(3)
  expect(follow.pin()?.version).toBe('1.0')

  vi.advanceTimersByTime(5 * 60_000)
  await follow.refreshPin()
  expect(follow.pin()?.version).toBe('2.0')
})
