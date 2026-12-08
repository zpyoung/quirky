import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcessMock, existsSyncMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn(),
  existsSyncMock: vi.fn()
}))

vi.mock('@quirky/process-host', () => ({ runProcess: runProcessMock }))
vi.mock('node:fs', () => ({ existsSync: existsSyncMock }))

import { runMacosLoginSessionPtyProbe } from './macos-login-session-pty-probe'

const finished = { code: 0, signal: null, stderr: '', timedOut: false, outputTruncated: false }

describe('runMacosLoginSessionPtyProbe', () => {
  beforeEach(() => {
    existsSyncMock.mockReturnValue(true)
    runProcessMock.mockReset()
  })

  it('runs login under expect-owned PTY and requires its marker plus a clean exit', async () => {
    const abortController = new AbortController()
    runProcessMock.mockResolvedValue({ ...finished, stdout: '^D\b\bQUIRKY_LOGIN_PREFLIGHT_OK' })

    await expect(
      runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024, abortController.signal)
    ).resolves.toEqual({ ok: true, conclusive: true, reason: 'accepted' })
    expect(runProcessMock).toHaveBeenCalledWith(
      expect.objectContaining({
        program: '/usr/bin/expect',
        args: [
          '-c',
          expect.stringContaining(
            'spawn -noecho /usr/bin/login -flpq $env(QUIRKY_LOGIN_PROBE_USERNAME)'
          )
        ],
        cwd: '/Users/ada',
        env: expect.objectContaining({ QUIRKY_LOGIN_PROBE_USERNAME: 'ada' }),
        killOnOutputLimit: true,
        maxOutputBytes: 1_024,
        signal: abortController.signal,
        timeoutMs: 4_000
      })
    )
    expect(runProcessMock.mock.calls[0]?.[0].args[1]).toContain('send "\\004"; expect eof')
  })

  it('kills the spawned login when expect is terminated', async () => {
    runProcessMock.mockResolvedValue({ ...finished, stdout: '' })
    await runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)
    const script: string = runProcessMock.mock.calls[0]?.[0].args[1]
    expect(script.indexOf('spawn -noecho')).toBeLessThan(script.indexOf('trap {'))
    expect(script).toContain('exec /bin/kill -KILL [exp_pid]')
  })

  it('treats a natural exit without the marker as a conclusive rejection', async () => {
    runProcessMock.mockResolvedValue({ ...finished, stdout: 'Login incorrect\r\nlogin: ' })

    await expect(runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)).resolves.toEqual({
      ok: false,
      conclusive: true,
      reason: 'rejected'
    })
  })

  it('keeps a timeout or output overflow inconclusive', async () => {
    runProcessMock.mockResolvedValue({ ...finished, code: null, stdout: '', timedOut: true })
    await expect(runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)).resolves.toEqual({
      ok: false,
      conclusive: false,
      reason: 'timeout'
    })

    runProcessMock.mockResolvedValue({ ...finished, stdout: '', outputTruncated: true })
    await expect(runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)).resolves.toEqual({
      ok: false,
      conclusive: false,
      reason: 'error'
    })
  })

  it('does not mistake an expect wrapper failure for a PAM rejection', async () => {
    runProcessMock.mockResolvedValue({ ...finished, code: 1, stdout: '' })

    await expect(runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)).resolves.toEqual({
      ok: false,
      conclusive: false,
      reason: 'error'
    })
  })

  it('fails safe without spawning when expect is unavailable', async () => {
    existsSyncMock.mockReturnValue(false)

    await expect(runMacosLoginSessionPtyProbe('ada', '/Users/ada', 4_000, 1_024)).resolves.toEqual({
      ok: false,
      conclusive: false,
      reason: 'error'
    })
    expect(runProcessMock).not.toHaveBeenCalled()
  })
})
