import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runProcessMock, lstatMock, readFileMock, rmMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn(),
  lstatMock: vi.fn(),
  readFileMock: vi.fn(),
  rmMock: vi.fn()
}))

// Why mock the chokepoint: this suite asserts that nothing spawns a process.
vi.mock('@quirky/process-host', () => ({
  runProcess: runProcessMock
}))

vi.mock('node:fs/promises', () => ({
  lstat: lstatMock,
  readFile: readFileMock,
  rm: rmMock
}))

import { getLocalWorktreePathAccess, removeLocalWorktreePath } from './local-worktree-filesystem'

function completeExecFile(stdout = ''): void {
  runProcessMock.mockResolvedValue({ code: 0, signal: null, stdout, stderr: '', timedOut: false })
}

describe('local worktree filesystem runtime access', () => {
  beforeEach(() => {
    runProcessMock.mockReset()
    lstatMock.mockReset()
    readFileMock.mockReset()
    rmMock.mockReset()
    completeExecFile()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses host filesystem operations', async () => {
    lstatMock.mockResolvedValue({ type: 'file' })
    readFileMock.mockResolvedValue('gitdir: ../.git/worktrees/feature')

    const access = getLocalWorktreePathAccess()
    await access.statPath('/repo/.git')
    await access.readPath('/repo/.git')
    await removeLocalWorktreePath('/repo/feature')

    expect(lstatMock).toHaveBeenCalledWith('/repo/.git')
    expect(readFileMock).toHaveBeenCalledWith('/repo/.git', 'utf8')
    expect(rmMock).toHaveBeenCalledWith(
      '/repo/feature',
      expect.objectContaining({
        recursive: true,
        force: true
      })
    )
    expect(runProcessMock).not.toHaveBeenCalled()
  })

  it('does not retry host removal failures', async () => {
    const error = Object.assign(new Error('Directory not empty'), { code: 'ENOTEMPTY' })
    rmMock.mockRejectedValue(error)

    await expect(removeLocalWorktreePath('/repo/feature')).rejects.toBe(error)
    expect(rmMock).toHaveBeenCalledTimes(1)
  })
})
