/**
 * `repo.gitAvailable` gates the create dialog's Git option on a runtime/remote host. Only a spawn
 * that never started may answer `false`; everything else rejects so the renderer's existing
 * `unknown` branch stays reachable instead of collapsing to a false "no Git here".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsyncMock } = vi.hoisted(() => ({ gitExecFileAsyncMock: vi.fn() }))

vi.mock('../git/runner', () => ({ gitExecFileAsync: gitExecFileAsyncMock }))

import { RuntimeServerEnvironmentCommands } from './runtime-server-environment-commands'

describe('RuntimeServerEnvironmentCommands.isGitAvailable', () => {
  const commands = new RuntimeServerEnvironmentCommands()

  beforeEach(() => {
    gitExecFileAsyncMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers true when git reports its version', async () => {
    gitExecFileAsyncMock.mockResolvedValue({ stdout: 'git version 2.25.1\n', stderr: '' })
    await expect(commands.isGitAvailable()).resolves.toBe(true)
  })

  it('answers false only when the spawn itself found no binary', async () => {
    gitExecFileAsyncMock.mockRejectedValue(
      Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', syscall: 'spawn git' })
    )
    await expect(commands.isGitAvailable()).resolves.toBe(false)
  })

  it('rejects an ENOENT when the working directory disappeared', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(`${process.cwd()}-missing`)
    gitExecFileAsyncMock.mockRejectedValue(
      Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', syscall: 'spawn git' })
    )
    await expect(commands.isGitAvailable()).rejects.toThrow('spawn git ENOENT')
  })

  it.each([
    ['a non-spawn ENOENT', { code: 'ENOENT', syscall: 'open' }, 'open config ENOENT'],
    ['a timeout', {}, 'git --version timed out'],
    ['a failing git', { code: 128 }, 'fatal: detected dubious ownership']
  ])('rejects on %s rather than reporting no Git', async (_label, extra, message) => {
    gitExecFileAsyncMock.mockRejectedValue(Object.assign(new Error(message), extra))
    await expect(commands.isGitAvailable()).rejects.toThrow(message)
  })
})
