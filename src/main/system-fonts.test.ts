import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProcessResult, ProcessSpec } from '@quirky/process-host/process-spec'

const { runProcessMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>()
}))

// Why mock the chokepoint rather than child_process: the timeout, the output
// cap and the hidden console are runProcess's contract now, so this suite
// asserts what font discovery asks for, not how a process gets started.
vi.mock('@quirky/process-host', () => ({
  runProcess: runProcessMock
}))

const ok = (stdout: string): ProcessResult => ({
  code: 0,
  signal: null,
  stdout,
  stderr: '',
  timedOut: false
})

const timedOut: ProcessResult = {
  code: null,
  signal: 'SIGTERM',
  stdout: '',
  stderr: '',
  timedOut: true
}

function expectedFallbackFont(platform = process.platform): string {
  if (platform === 'darwin') {
    return 'SF Mono'
  }
  return 'JetBrains Mono'
}

async function withPlatform<T>(platform: NodeJS.Platform, fn: () => Promise<T>): Promise<T> {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  try {
    return await fn()
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  }
}

describe('listSystemFontFamilies', () => {
  afterEach(() => {
    vi.resetModules()
    runProcessMock.mockReset()
  })

  it('falls back when the platform font command never exits', async () => {
    runProcessMock.mockResolvedValue(timedOut)

    const { listSystemFontFamilies } = await import('./system-fonts')
    await expect(listSystemFontFamilies()).resolves.toContain(expectedFallbackFont())
  })

  it('falls back when the platform font command reports failure', async () => {
    runProcessMock.mockResolvedValue({
      code: 1,
      signal: null,
      stdout: '',
      stderr: 'nope',
      timedOut: false
    })

    const { listSystemFontFamilies } = await import('./system-fonts')
    await expect(listSystemFontFamilies()).resolves.toContain(expectedFallbackFont())
  })

  it.each([
    ['darwin' as NodeJS.Platform, 45_000],
    ['linux' as NodeJS.Platform, 15_000]
  ])('asks for the %s font command timeout of %dms', async (platform, timeoutMs) => {
    await withPlatform(platform, async () => {
      runProcessMock.mockResolvedValue(ok('Menlo\n'))
      const { listSystemFontFamilies } = await import('./system-fonts')
      await listSystemFontFamilies()

      expect(runProcessMock.mock.calls[0]?.[0].timeoutMs).toBe(timeoutMs)
    })
  })
})
