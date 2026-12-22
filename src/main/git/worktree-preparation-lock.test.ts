import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FilePromises from 'node:fs/promises'

const mocks = vi.hoisted(() => ({
  git: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  unlink: vi.fn()
}))
vi.mock('./runner', () => ({ gitExecFileAsync: mocks.git }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FilePromises>()),
  readFile: mocks.readFile,
  writeFile: mocks.writeFile,
  unlink: mocks.unlink
}))

import {
  lockWorktreePreparation,
  resolveWorktreePreparationLockPath,
  unlockWorktreePreparation,
  unlockWorktreePreparationAtPath
} from './worktree-preparation-lock'

const lockReason = 'quirky-create-preparation:v1:123:exact-session'
const commonDir = join(tmpdir(), 'repo', '.git')
const lockPath = join(commonDir, 'worktrees', 'prepared', 'locked')

beforeEach(() => {
  mocks.git.mockReset().mockImplementation(async (args: string[]) => ({
    stdout:
      args.includes('--git-path') && args.includes('--git-common-dir')
        ? `${lockPath}\n${commonDir}\n`
        : `${args.includes('--git-path') ? lockPath : commonDir}\n`
  }))
  mocks.readFile.mockReset().mockResolvedValue(`${lockReason}\n`)
  mocks.writeFile.mockReset().mockResolvedValue(undefined)
  mocks.unlink.mockReset().mockResolvedValue(undefined)
})

describe('targeted preparation lock ownership', () => {
  it('creates Git’s reason marker exclusively without enumerating worktrees', async () => {
    const controller = new AbortController()
    const options = {
      signal: controller.signal,
      timeout: 8000,
      admissionTier: 'interactive' as const
    }
    await lockWorktreePreparation('/prepared', lockReason, options)
    expect(mocks.git).toHaveBeenCalledExactlyOnceWith(
      ['rev-parse', '--git-path', 'locked', '--git-common-dir'],
      { cwd: '/prepared', ...options }
    )
    expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith(lockPath, `${lockReason}\n`, {
      flag: 'wx'
    })
  })

  it('preserves an existing lock if exclusive creation fails', async () => {
    const error = Object.assign(new Error('lock exists'), { code: 'EEXIST' })
    mocks.writeFile.mockRejectedValueOnce(error)
    await expect(lockWorktreePreparation('/prepared', lockReason, {})).rejects.toThrow(
      'lock owner changed'
    )
    expect(mocks.unlink).not.toHaveBeenCalled()
  })

  it('unlinks only the exact reason minted for this checkout', async () => {
    await unlockWorktreePreparation('/final', lockReason, {})
    expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(lockPath, 'utf8')
    expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(lockPath)
  })

  it('reuses a verified administrative path and reads the owner again before unlinking', async () => {
    await unlockWorktreePreparationAtPath(lockPath, lockReason)
    expect(mocks.git).not.toHaveBeenCalled()
    expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(lockPath, 'utf8')
    expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(lockPath)
  })

  it.each([
    'user lock\n',
    'quirky-create-preparation:v1:123:another-session\n',
    lockReason,
    `${lockReason}\n\n`
  ])('preserves a replacement owner: %s', async (reason) => {
    mocks.readFile.mockResolvedValueOnce(reason)
    await expect(unlockWorktreePreparation('/final', lockReason, {})).rejects.toThrow(
      'lock owner changed'
    )
    expect(mocks.unlink).not.toHaveBeenCalled()
  })

  it.each(['ENOENT', 'EACCES'])(
    'preserves the checkout when marker ownership cannot be read: %s',
    async (code) => {
      mocks.readFile.mockRejectedValueOnce(Object.assign(new Error('marker unavailable'), { code }))
      await expect(unlockWorktreePreparation('/final', lockReason, {})).rejects.toThrow(
        'lock owner changed'
      )
      expect(mocks.unlink).not.toHaveBeenCalled()
    }
  )

  it('honors cancellation after the path probe before writing a lock', async () => {
    const controller = new AbortController()
    const cancellation = new Error('lock canceled')
    mocks.git.mockImplementationOnce(async () => {
      controller.abort(cancellation)
      return { stdout: `${lockPath}\n${commonDir}\n` }
    })
    await expect(
      lockWorktreePreparation('/prepared', lockReason, { signal: controller.signal })
    ).rejects.toBe(cancellation)
    expect(mocks.git).toHaveBeenCalledOnce()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('honors cancellation during the ownership read before unlinking', async () => {
    const controller = new AbortController()
    const cancellation = new Error('unlock canceled')
    mocks.readFile.mockImplementationOnce(async () => {
      controller.abort(cancellation)
      return `${lockReason}\n`
    })
    await expect(
      unlockWorktreePreparationAtPath(lockPath, lockReason, controller.signal)
    ).rejects.toBe(cancellation)
    expect(mocks.unlink).not.toHaveBeenCalled()
  })
})

describe('combined preparation lock query', () => {
  it('reads embedded-newline pointers independently without changing their paths', async () => {
    const controller = new AbortController()
    const options = { signal: controller.signal, timeout: 6000 }
    const newlineCommon = join(tmpdir(), 'repo\nnewline', '.git')
    const newlineLock = join(newlineCommon, 'worktrees', 'prepared', 'locked')
    mocks.git.mockImplementation(async (args: string[]) => ({
      stdout:
        args.includes('--git-path') && args.includes('--git-common-dir')
          ? `${newlineLock}\n${newlineCommon}\n`
          : `${args.includes('--git-path') ? newlineLock : newlineCommon}\n`
    }))

    await expect(lockWorktreePreparation('/prepared', lockReason, options)).resolves.toBe(
      newlineLock
    )
    expect(mocks.git.mock.calls).toEqual([
      [['rev-parse', '--git-path', 'locked', '--git-common-dir'], { cwd: '/prepared', ...options }],
      [['rev-parse', '--git-path', 'locked'], { cwd: '/prepared', ...options }],
      [['rev-parse', '--git-common-dir'], { cwd: '/prepared', ...options }]
    ])
    expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith(newlineLock, `${lockReason}\n`, {
      flag: 'wx'
    })
  })

  it.each(['create', 'unlock'] as const)(
    'refuses a foreign administrative path before %s touches its marker',
    async (operation) => {
      const foreignLock = join(tmpdir(), 'other', '.git', 'worktrees', 'prepared', 'locked')
      mocks.git.mockResolvedValueOnce({ stdout: `${foreignLock}\n${commonDir}\n` })
      const run = operation === 'create' ? lockWorktreePreparation : unlockWorktreePreparation
      await expect(run('/prepared', lockReason, {})).rejects.toThrow('linked worktree lock path')
      expect(mocks.git).toHaveBeenCalledOnce()
      expect(mocks.readFile).not.toHaveBeenCalled()
      expect(mocks.writeFile).not.toHaveBeenCalled()
      expect(mocks.unlink).not.toHaveBeenCalled()
    }
  )

  it.each(['create', 'unlock'] as const)(
    'keeps a failed combined Git read visible before %s touches a marker',
    async (operation) => {
      const failure = new Error('Git cannot read the preparation')
      mocks.git.mockRejectedValueOnce(failure)
      const run = operation === 'create' ? lockWorktreePreparation : unlockWorktreePreparation
      await expect(run('/prepared', lockReason, {})).rejects.toBe(failure)
      expect(mocks.git).toHaveBeenCalledOnce()
      expect(mocks.readFile).not.toHaveBeenCalled()
      expect(mocks.writeFile).not.toHaveBeenCalled()
      expect(mocks.unlink).not.toHaveBeenCalled()
    }
  )

  it('keeps a failed independent pointer read visible after an ambiguous response', async () => {
    const failure = new Error('common directory is unavailable')
    mocks.git.mockResolvedValueOnce({ stdout: 'ambiguous\n' }).mockImplementation(async (args) => {
      if (args.includes('--git-common-dir')) {
        throw failure
      }
      return { stdout: `${lockPath}\n` }
    })
    await expect(lockWorktreePreparation('/prepared', lockReason, {})).rejects.toBe(failure)
    expect(mocks.git).toHaveBeenCalledTimes(3)
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.unlink).not.toHaveBeenCalled()
  })

  it('forwards cancellation to both independent reads and never creates a marker', async () => {
    const controller = new AbortController()
    const cancellation = new Error('fallback canceled')
    const options = { signal: controller.signal, timeout: 6000 }
    mocks.git.mockResolvedValueOnce({ stdout: 'ambiguous\n' }).mockImplementation(async (args) => {
      if (args.includes('--git-path')) {
        controller.abort(cancellation)
        return { stdout: `${lockPath}\n` }
      }
      return { stdout: `${commonDir}\n` }
    })
    await expect(lockWorktreePreparation('/prepared', lockReason, options)).rejects.toBe(
      cancellation
    )
    expect(mocks.git.mock.calls).toEqual([
      [['rev-parse', '--git-path', 'locked', '--git-common-dir'], { cwd: '/prepared', ...options }],
      [['rev-parse', '--git-path', 'locked'], { cwd: '/prepared', ...options }],
      [['rev-parse', '--git-common-dir'], { cwd: '/prepared', ...options }]
    ])
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })
})

describe('Git preparation lock path resolution', () => {
  it.each([
    {
      path: '/prepared',
      lock: '/repo/.git/worktrees/prepared/locked\n',
      common: '/repo/.git\n',
      expected: '/repo/.git/worktrees/prepared/locked'
    },
    {
      path: '/workspace/prepared',
      lock: '../../repo/.git/worktrees/prepared/locked\n',
      common: '../../repo/.git\n',
      expected: '/repo/.git/worktrees/prepared/locked'
    },
    {
      path: '/workspace/new\nline/prepared',
      lock: '/repo/new\nline/.git/worktrees/prepared/locked\n',
      common: '/repo/new\nline/.git\n',
      expected: '/repo/new\nline/.git/worktrees/prepared/locked'
    }
  ])('resolves the administration lock path for $path', ({ path, lock, common, expected }) => {
    expect(resolveWorktreePreparationLockPath(path, lock, common)).toBe(expected)
  })

  it.each([
    { lock: '/repo/.git/locked\n', common: '/repo/.git\n' },
    { lock: '/other/.git/worktrees/prepared/locked\n', common: '/repo/.git\n' },
    { lock: '/repo/.git/worktrees/prepared/nested/locked\n', common: '/repo/.git\n' },
    { lock: '/repo/.git/worktrees/prepared/locked\n', common: '' }
  ])('rejects a path without one linked administration entry: $lock', ({ lock, common }) => {
    expect(() => resolveWorktreePreparationLockPath('/prepared', lock, common)).toThrow(
      'linked worktree lock path'
    )
  })
})
