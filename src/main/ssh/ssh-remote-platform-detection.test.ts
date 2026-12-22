import type * as ExecCommandModule from './remote-exec/remote-exec-command'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshConnection } from './connection/ssh-connection'
import { resolveQuirkydRemoteContext } from '../managed-server/install/quirkyd-remote-context'
import { createTarget } from './connection/ssh-connection-test-fixtures'

const execCommandMock = vi.hoisted(() => vi.fn())

vi.mock('./remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: execCommandMock
}))

const { detectRemoteHostPlatform } = await import('./ssh-remote-platform-detection')

const conn = {} as SshConnection

/** OpenSSH refuses session channels past MaxSessions with reason 2 + "open failed". */
function maxSessionsError(): Error {
  return Object.assign(new Error('(SSH) Channel open failure: open failed'), { reason: 2 })
}

describe('detectRemoteHostPlatform', () => {
  beforeEach(() => {
    execCommandMock.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('detects POSIX hosts from uname output', async () => {
    execCommandMock.mockResolvedValueOnce('__QUIRKY_REMOTE_PLATFORM__ Linux   x86_64\n')

    await expect(detectRemoteHostPlatform(conn)).resolves.toMatchObject({
      relayPlatform: 'linux-x64',
      os: 'linux',
      arch: 'x64'
    })
    expect(execCommandMock).toHaveBeenCalledWith(
      conn,
      "printf '\\n%s ' '__QUIRKY_REMOTE_PLATFORM__'; uname -sm"
    )
  })

  it('refuses an Intel Mac before attempting setup or probing another shell', async () => {
    execCommandMock.mockResolvedValueOnce(
      '__QUIRKY_REMOTE_PLATFORM__ Darwin arm64\n' + '__QUIRKY_REMOTE_PLATFORM__ Darwin x86_64\n'
    )

    await expect(resolveQuirkydRemoteContext(createTarget(), conn)).rejects.toMatchObject({
      name: 'QuirkydHostUnsupportedError',
      message: expect.stringContaining('Apple silicon Mac')
    })
    expect(execCommandMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a marker concatenated to unterminated startup noise', async () => {
    execCommandMock.mockResolvedValueOnce(
      'startup noise__QUIRKY_REMOTE_PLATFORM__ Linux x86_64\n' +
        '__QUIRKY_REMOTE_PLATFORM__ Linux arm64\n'
    )

    await expect(detectRemoteHostPlatform(conn)).resolves.toMatchObject({
      relayPlatform: 'linux-arm64'
    })
  })

  it('refuses a Windows host by name when uname is unavailable', async () => {
    execCommandMock
      .mockRejectedValueOnce(new Error("'printf' is not recognized"))
      .mockResolvedValueOnce('\r\nMicrosoft Windows [Version 10.0.20348.2113]\r\n')

    await expect(resolveQuirkydRemoteContext(createTarget(), conn)).rejects.toMatchObject({
      name: 'QuirkydHostUnsupportedError'
    })
    expect(execCommandMock).toHaveBeenCalledTimes(2)
    expect(execCommandMock).toHaveBeenLastCalledWith(conn, 'cmd.exe /c ver', { wrapCommand: false })
  })

  it('returns null for an unsupported uname without probing further', async () => {
    execCommandMock.mockResolvedValueOnce('__QUIRKY_REMOTE_PLATFORM__ MINGW64_NT-10.0 x86_64\n')

    await expect(detectRemoteHostPlatform(conn)).resolves.toBeNull()
    expect(execCommandMock).toHaveBeenCalledTimes(1)
  })

  it('does not use whitespace regex splitting for remote platform output', async () => {
    const splitSpy = vi.spyOn(String.prototype, 'split')
    execCommandMock.mockResolvedValueOnce('__QUIRKY_REMOTE_PLATFORM__ Darwin      arm64 extra')

    await expect(detectRemoteHostPlatform(conn)).resolves.toMatchObject({
      relayPlatform: 'darwin-arm64'
    })

    const usedWhitespaceFieldSplit = splitSpy.mock.calls.some(
      ([separator]) => separator instanceof RegExp && separator.source.includes('\\s+')
    )
    splitSpy.mockRestore()
    expect(usedWhitespaceFieldSplit).toBe(false)
  })
})

describe('detectRemoteHostPlatform failure reporting', () => {
  beforeEach(() => {
    execCommandMock.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not misreport a refused exec channel as an unsupported platform', async () => {
    execCommandMock.mockRejectedValue(maxSessionsError())

    // The host is linux-x64 and fully supported; the probe never ran.
    await expect(detectRemoteHostPlatform(conn)).rejects.toThrow(/open failed/iu)
    await expect(detectRemoteHostPlatform(conn)).rejects.toMatchObject({
      cause: expect.objectContaining({ reason: 2 })
    })
    // Both probes run: the second gets a fresh session-channel retry budget.
    expect(execCommandMock).toHaveBeenCalledTimes(4)
  })

  it('still recognizes Windows when the uname probe hits the session limit', async () => {
    execCommandMock
      .mockRejectedValueOnce(maxSessionsError())
      .mockResolvedValueOnce('Microsoft Windows [Version 10.0.20348.2113]')

    await expect(detectRemoteHostPlatform(conn)).resolves.toBeNull()
  })

  it('skips the second probe when the first channel never confirmed close', async () => {
    const error = Object.assign(new Error('boom'), { sshChannelCloseConfirmed: false })
    execCommandMock.mockRejectedValueOnce(error)

    await expect(detectRemoteHostPlatform(conn)).rejects.toBe(error)
    expect(execCommandMock).toHaveBeenCalledTimes(1)
  })

  it('skips the second probe when the first was cancelled', async () => {
    const error = Object.assign(new Error('SSH operation was cancelled'), { name: 'AbortError' })
    execCommandMock.mockRejectedValueOnce(error)

    await expect(detectRemoteHostPlatform(conn)).rejects.toBe(error)
    expect(execCommandMock).toHaveBeenCalledTimes(1)
  })

  it('prefers a refused channel over the other probe non-zero exit', async () => {
    execCommandMock
      .mockRejectedValueOnce(new Error('Command "sh -c ..." failed (exit 127): sh: not found'))
      .mockRejectedValueOnce(maxSessionsError())

    await expect(detectRemoteHostPlatform(conn)).rejects.toThrow(/open failed/u)
    await expect(detectRemoteHostPlatform(conn)).rejects.not.toThrow(/exit 127/u)
  })

  it('reports the raw probe output when a POSIX host yields no marker line', async () => {
    // Restricted shell / ForceCommand: the probe command is swallowed, banner only.
    execCommandMock.mockResolvedValue('Welcome to pc-server05\n')

    await expect(detectRemoteHostPlatform(conn)).rejects.toThrow(/pc-server05/u)
  })

  it('truncates a long banner in the thrown message but logs a longer tail', async () => {
    execCommandMock.mockResolvedValue(`${'banner line\n'.repeat(500)}goodbye\n`)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const error = await detectRemoteHostPlatform(conn).catch((err: Error) => err)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain('\n')
    expect((error as Error).message.length).toBeLessThanOrEqual(300)
    expect(String(warnSpy.mock.calls[0]?.[0]).length).toBeGreaterThan(600)
  })

  it('does not read a look-alike timeout message as a timed-out channel', async () => {
    execCommandMock
      .mockRejectedValueOnce(new Error('uname unavailable'))
      .mockRejectedValueOnce(new Error('the agent it launched timed out after 30s'))

    await expect(detectRemoteHostPlatform(conn)).rejects.toThrow(/uname unavailable/u)
  })
})
